//! X11 forwarding: remote graphical programs draw on the local X server
//! (Xorg/XWayland on Linux, XQuartz on macOS, VcXsrv/X410/Xming on Windows).
//!
//! Like OpenSSH, the server only ever sees a random *fake* cookie. Each X11
//! channel the server opens must present that cookie in its connection setup;
//! NexTerm checks it, swaps in the real local cookie (from `xauth`, when one
//! exists) and only then connects to the local display. Channels with a wrong
//! cookie, or arriving on a connection where forwarding was not enabled, are
//! refused.

use std::sync::Arc;

use rand::Rng;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::error::{AppError, AppResult};

pub const AUTH_PROTO: &str = "MIT-MAGIC-COOKIE-1";

/// Where the local X server listens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Display {
    /// Unix socket path (`:0` → `/tmp/.X11-unix/X0`, or an XQuartz path).
    Unix { path: String, number: u32, screen: u32 },
    /// TCP: `host:N` → `host:6000+N`.
    Tcp { host: String, number: u32, screen: u32 },
}

impl Display {
    pub fn screen(&self) -> u32 {
        match self {
            Display::Unix { screen, .. } | Display::Tcp { screen, .. } => *screen,
        }
    }

    /// The form `xauth` understands.
    fn xauth_name(&self) -> String {
        match self {
            Display::Unix { number, .. } => format!(":{number}"),
            Display::Tcp { host, number, .. } => format!("{host}:{number}"),
        }
    }
}

/// Parses a `DISPLAY` value: `:0`, `:1.0`, `localhost:10.0`, `unix:0`,
/// `/private/tmp/…/org.xquartz:0`. On Windows there are no Unix sockets, so
/// `:0` means `localhost:0` (VcXsrv and friends listen on TCP 6000).
pub fn parse_display(value: &str) -> AppResult<Display> {
    let bad =
        || AppError::Validation(format!("'{value}' is not a valid X display (expected e.g. :0 or localhost:0.0)"));
    let value = value.trim();
    let (host, rest) = value.rsplit_once(':').ok_or_else(bad)?;
    let (num, screen) = match rest.split_once('.') {
        Some((n, s)) => (n, s),
        None => (rest, "0"),
    };
    let number: u32 = num.parse().map_err(|_| bad())?;
    let screen: u32 = screen.parse().map_err(|_| bad())?;
    if number > 1000 || host.contains(char::is_whitespace) {
        return Err(bad());
    }
    if host.starts_with('/') {
        // XQuartz: the socket is the whole value minus the screen suffix.
        let path = match rest.split_once('.') {
            Some((n, _)) => format!("{host}:{n}"),
            None => value.to_string(),
        };
        return Ok(Display::Unix { path, number, screen });
    }
    if (host.is_empty() || host == "unix") && !cfg!(windows) {
        return Ok(Display::Unix { path: format!("/tmp/.X11-unix/X{number}"), number, screen });
    }
    let host = if host.is_empty() || host == "unix" { "localhost".to_string() } else { host.to_string() };
    Ok(Display::Tcp { host, number, screen })
}

/// The display to forward to: the session's setting, else `$DISPLAY`, else
/// `localhost:0.0` on Windows (the usual X server default).
pub fn resolve_display(configured: Option<&str>) -> AppResult<Display> {
    let value = configured
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .or_else(|| std::env::var("DISPLAY").ok().filter(|v| !v.is_empty()))
        .or_else(|| cfg!(windows).then(|| "localhost:0.0".to_string()))
        .ok_or_else(|| {
            AppError::Validation(
                "X11 forwarding needs a local X server, but DISPLAY is not set. Start one (XQuartz on macOS) or set \
                 the display in the session's options."
                    .into(),
            )
        })?;
    parse_display(&value)
}

/// One connection's X11 forwarding state. The fake cookie is random per
/// connection and the real cookie never leaves this computer.
pub struct X11Forward {
    display: Display,
    fake_cookie: [u8; 16],
    real_cookie: Option<Vec<u8>>,
}

impl std::fmt::Debug for X11Forward {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("X11Forward").field("display", &self.display).finish_non_exhaustive()
    }
}

impl X11Forward {
    pub fn new(display: Display) -> Arc<Self> {
        let mut fake_cookie = [0u8; 16];
        rand::rng().fill_bytes(&mut fake_cookie);
        let real_cookie = local_cookie(&display);
        Arc::new(Self { display, fake_cookie, real_cookie })
    }

    #[cfg(test)]
    fn with_cookies(display: Display, fake: [u8; 16], real: Option<Vec<u8>>) -> Arc<Self> {
        Arc::new(Self { display, fake_cookie: fake, real_cookie: real })
    }

    pub fn display(&self) -> &Display {
        &self.display
    }

    pub fn fake_cookie_hex(&self) -> String {
        hex(&self.fake_cookie)
    }

    /// Handles one X11 channel: checks the fake cookie, rewrites the setup
    /// with the real one, then relays both ways.
    pub async fn relay<S>(self: Arc<Self>, mut remote: S) -> AppResult<()>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let setup = self.check_and_rewrite(&mut remote).await?;
        match &self.display {
            #[cfg(unix)]
            Display::Unix { path, .. } => {
                let mut local = tokio::net::UnixStream::connect(path)
                    .await
                    .map_err(|e| AppError::Ssh(format!("cannot reach the local X server at {path}: {e}")))?;
                local.write_all(&setup).await?;
                let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
            }
            #[cfg(not(unix))]
            Display::Unix { path, .. } => {
                return Err(AppError::Ssh(format!("Unix-socket X displays ({path}) are not supported here")));
            }
            Display::Tcp { host, number, .. } => {
                let port = 6000 + *number as u16;
                let mut local = tokio::net::TcpStream::connect((host.as_str(), port))
                    .await
                    .map_err(|e| AppError::Ssh(format!("cannot reach the local X server at {host}:{port}: {e}")))?;
                local.write_all(&setup).await?;
                let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
            }
        }
        Ok(())
    }

    /// Reads the X11 connection setup from the server side and returns it with
    /// the authorization replaced. Refuses anything but our fake cookie.
    async fn check_and_rewrite<S: AsyncRead + Unpin>(&self, remote: &mut S) -> AppResult<Vec<u8>> {
        let mut head = [0u8; 12];
        remote.read_exact(&mut head).await?;
        let be = match head[0] {
            b'B' => true,
            b'l' => false,
            _ => return Err(AppError::Ssh("malformed X11 connection setup".into())),
        };
        let u16_at = |i: usize| {
            if be {
                u16::from_be_bytes([head[i], head[i + 1]])
            } else {
                u16::from_le_bytes([head[i], head[i + 1]])
            }
        };
        let (name_len, data_len) = (u16_at(6) as usize, u16_at(8) as usize);
        let mut name = vec![0u8; pad4(name_len)];
        remote.read_exact(&mut name).await?;
        let mut data = vec![0u8; pad4(data_len)];
        remote.read_exact(&mut data).await?;
        let ok = &name[..name_len] == AUTH_PROTO.as_bytes() && constant_eq(&data[..data_len], &self.fake_cookie);
        if !ok {
            return Err(AppError::Ssh("X11 connection refused: wrong authorization cookie".into()));
        }
        let (new_name, new_data): (&[u8], &[u8]) = match &self.real_cookie {
            Some(real) => (AUTH_PROTO.as_bytes(), real),
            None => (b"", b""),
        };
        let mut out = head[..6].to_vec();
        let put =
            |out: &mut Vec<u8>, v: u16| out.extend_from_slice(&if be { v.to_be_bytes() } else { v.to_le_bytes() });
        put(&mut out, new_name.len() as u16);
        put(&mut out, new_data.len() as u16);
        out.extend_from_slice(&head[10..12]);
        out.extend_from_slice(new_name);
        out.resize(out.len() + pad4(new_name.len()) - new_name.len(), 0);
        out.extend_from_slice(new_data);
        out.resize(out.len() + pad4(new_data.len()) - new_data.len(), 0);
        Ok(out)
    }
}

fn pad4(n: usize) -> usize {
    n.div_ceil(4) * 4
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The local display's MIT cookie, read with `xauth list <display>` (fixed
/// program, display passed as an argument, never through a shell). `None`
/// when there is no xauth or no cookie: the setup is then sent without
/// authorization, which X servers started with access control off accept.
fn local_cookie(display: &Display) -> Option<Vec<u8>> {
    let out = std::process::Command::new("xauth").arg("list").arg(display.xauth_name()).output().ok()?;
    parse_xauth_list(&String::from_utf8_lossy(&out.stdout))
}

fn parse_xauth_list(out: &str) -> Option<Vec<u8>> {
    out.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let (_, proto, cookie) = (parts.next()?, parts.next()?, parts.next()?);
        if proto != AUTH_PROTO || cookie.len() % 2 != 0 {
            return None;
        }
        (0..cookie.len()).step_by(2).map(|i| u8::from_str_radix(&cookie[i..i + 2], 16).ok()).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_displays() {
        if !cfg!(windows) {
            assert_eq!(
                parse_display(":0").unwrap(),
                Display::Unix { path: "/tmp/.X11-unix/X0".into(), number: 0, screen: 0 }
            );
        }
        assert_eq!(
            parse_display("localhost:10.1").unwrap(),
            Display::Tcp { host: "localhost".into(), number: 10, screen: 1 }
        );
        assert_eq!(
            parse_display("/private/tmp/com.apple.launchd.x/org.xquartz:0").unwrap(),
            Display::Unix { path: "/private/tmp/com.apple.launchd.x/org.xquartz:0".into(), number: 0, screen: 0 }
        );
        assert!(parse_display("nonsense").is_err());
        assert!(parse_display("host:abc").is_err());
    }

    #[test]
    fn parses_xauth_output() {
        let out = "myhost/unix:0  MIT-MAGIC-COOKIE-1  00ff10a0\n";
        assert_eq!(parse_xauth_list(out), Some(vec![0x00, 0xff, 0x10, 0xa0]));
        assert_eq!(parse_xauth_list("x XDM-AUTHORIZATION-1 abcd\n"), None);
    }

    fn setup(order: u8, name: &[u8], data: &[u8]) -> Vec<u8> {
        let le = order == b'l';
        let p = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let mut v = vec![order, 0];
        v.extend_from_slice(&p(11));
        v.extend_from_slice(&p(0));
        v.extend_from_slice(&p(name.len() as u16));
        v.extend_from_slice(&p(data.len() as u16));
        v.extend_from_slice(&[0, 0]);
        v.extend_from_slice(name);
        v.resize(v.len() + pad4(name.len()) - name.len(), 0);
        v.extend_from_slice(data);
        v.resize(v.len() + pad4(data.len()) - data.len(), 0);
        v
    }

    #[tokio::test]
    async fn rewrites_the_fake_cookie_and_refuses_others() {
        let fake = [7u8; 16];
        let disp = Display::Tcp { host: "localhost".into(), number: 0, screen: 0 };
        for order in *b"lB" {
            let fw = X11Forward::with_cookies(disp.clone(), fake, Some(vec![9u8; 16]));
            let got = fw.check_and_rewrite(&mut &setup(order, AUTH_PROTO.as_bytes(), &fake)[..]).await.unwrap();
            assert_eq!(got, setup(order, AUTH_PROTO.as_bytes(), &[9u8; 16]));

            let fw = X11Forward::with_cookies(disp.clone(), fake, None);
            let got = fw.check_and_rewrite(&mut &setup(order, AUTH_PROTO.as_bytes(), &fake)[..]).await.unwrap();
            assert_eq!(got, setup(order, b"", b""));

            let bad = fw.check_and_rewrite(&mut &setup(order, AUTH_PROTO.as_bytes(), &[1u8; 16])[..]).await;
            assert!(bad.is_err());
            let none = fw.check_and_rewrite(&mut &setup(order, b"", b"")[..]).await;
            assert!(none.is_err());
        }
    }
}
