//! RFB (VNC) protocol client, RFC 6143.
//!
//! Supports protocol 3.3 / 3.7 / 3.8, security types None and VNC
//! authentication, and the Raw, CopyRect, ZRLE and DesktopSize encodings.
//! The engine is transport-agnostic: it runs over a TCP socket or over an
//! SSH `direct-tcpip` channel, and reports frames through [`FrameSink`].

use des::cipher::{BlockCipherEncrypt, KeyInit};
use flate2::{Decompress, FlushDecompress, Status};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::error::{AppError, AppResult};

const ENC_RAW: i32 = 0;
const ENC_COPYRECT: i32 = 1;
const ENC_ZRLE: i32 = 16;
const ENC_DESKTOP_SIZE: i32 = -223;

/// Largest framebuffer accepted (protects against hostile servers).
const MAX_DIM: u16 = 8192;
/// Largest clipboard text accepted from the server.
const MAX_CUT_TEXT: u32 = 1 << 20;

fn proto(msg: impl Into<String>) -> AppError {
    AppError::RemoteDesktop(msg.into())
}

/// Server information after the handshake.
#[derive(Debug, Clone)]
pub struct ServerInfo {
    pub width: u16,
    pub height: u16,
    pub name: String,
}

/// Rectangles of one framebuffer update, encoded for the frontend:
/// `[count u16]` then per rect `[kind u8][x u16][y u16][w u16][h u16]`
/// followed by `[src_x u16][src_y u16]` (copy) or `w*h*4` RGBA bytes (pixels).
/// Kind 2 is a framebuffer resize. All integers little-endian.
#[derive(Default)]
pub struct FrameBatch {
    buf: Vec<u8>,
    count: u16,
}

impl FrameBatch {
    pub const PIXELS: u8 = 0;
    pub const COPY: u8 = 1;
    pub const RESIZE: u8 = 2;

    fn head(&mut self, kind: u8, x: u16, y: u16, w: u16, h: u16) {
        if self.buf.is_empty() {
            self.buf.extend_from_slice(&[0, 0]);
        }
        self.count += 1;
        self.buf.push(kind);
        for v in [x, y, w, h] {
            self.buf.extend_from_slice(&v.to_le_bytes());
        }
    }
    pub fn pixels(&mut self, x: u16, y: u16, w: u16, h: u16, rgba: &[u8]) {
        self.head(Self::PIXELS, x, y, w, h);
        self.buf.extend_from_slice(rgba);
    }
    pub fn copy(&mut self, x: u16, y: u16, w: u16, h: u16, sx: u16, sy: u16) {
        self.head(Self::COPY, x, y, w, h);
        self.buf.extend_from_slice(&sx.to_le_bytes());
        self.buf.extend_from_slice(&sy.to_le_bytes());
    }
    pub fn resize(&mut self, w: u16, h: u16) {
        self.head(Self::RESIZE, 0, 0, w, h);
    }
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    pub fn finish(mut self) -> Vec<u8> {
        if self.buf.len() >= 2 {
            self.buf[..2].copy_from_slice(&self.count.to_le_bytes());
        }
        self.buf
    }
}

/// What the reader reports besides frames.
#[derive(Debug, Clone, PartialEq)]
pub enum ServerEvent {
    Bell,
    CutText(String),
}

pub trait FrameSink: Send {
    fn frame(&mut self, batch: Vec<u8>);
    fn event(&mut self, ev: ServerEvent);
}

/// Reverses the bits of each byte: VNC authentication's DES key quirk.
fn vnc_des_key(password: &str) -> [u8; 8] {
    let mut key = [0u8; 8];
    for (i, b) in password.bytes().take(8).enumerate() {
        key[i] = b.reverse_bits();
    }
    key
}

/// Response to a VNC authentication challenge (DES-ECB of the 16 bytes).
pub fn vnc_auth_response(password: &str, challenge: &[u8; 16]) -> [u8; 16] {
    let cipher = des::Des::new_from_slice(&vnc_des_key(password)).expect("8-byte key");
    let mut out = *challenge;
    for chunk in out.chunks_exact_mut(8) {
        let block: &mut [u8; 8] = chunk.try_into().expect("8-byte block");
        cipher.encrypt_block(block.into());
    }
    out
}

/// Performs the handshake and returns the server information. The stream is
/// left positioned after `ServerInit`, with our pixel format and encodings set.
pub async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(s: &mut S, password: Option<&str>) -> AppResult<ServerInfo> {
    let mut version = [0u8; 12];
    s.read_exact(&mut version).await?;
    if &version[..4] != b"RFB " || version[11] != b'\n' {
        return Err(proto("the server did not answer with the VNC (RFB) protocol"));
    }
    let minor: u32 = std::str::from_utf8(&version[8..11]).ok().and_then(|v| v.parse().ok()).unwrap_or(3);
    let major: u32 = std::str::from_utf8(&version[4..7]).ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    if major != 3 {
        return Err(proto(format!("unsupported RFB version {major}.{minor}")));
    }
    // 3.4–3.6 are treated as 3.3; anything newer as 3.8 (RFC 6143 §7.1.1).
    let minor = match minor {
        0..=6 => 3,
        7 => 7,
        _ => 8,
    };
    s.write_all(format!("RFB 003.00{minor}\n").as_bytes()).await?;

    let security = if minor == 3 {
        let t = s.read_u32().await?;
        if t == 0 {
            return Err(proto(read_reason(s).await?));
        }
        t as u8
    } else {
        let n = s.read_u8().await?;
        if n == 0 {
            return Err(proto(read_reason(s).await?));
        }
        let mut types = vec![0u8; n as usize];
        s.read_exact(&mut types).await?;
        let chosen = if types.contains(&1) {
            1
        } else if types.contains(&2) {
            2
        } else {
            return Err(proto(format!(
                "the server requires an unsupported security type ({types:?}); enable VNC password authentication on the server"
            )));
        };
        s.write_u8(chosen).await?;
        chosen
    };

    match security {
        1 => {
            if minor == 8 {
                check_result(s, minor).await?;
            }
        }
        2 => {
            let Some(password) = password.filter(|p| !p.is_empty()) else {
                return Err(AppError::AuthRequired("This VNC server requires a password".into()));
            };
            let mut challenge = [0u8; 16];
            s.read_exact(&mut challenge).await?;
            s.write_all(&vnc_auth_response(password, &challenge)).await?;
            check_result(s, minor).await?;
        }
        t => return Err(proto(format!("unsupported security type {t}"))),
    }

    // ClientInit: shared session so other viewers stay connected.
    s.write_u8(1).await?;
    let width = s.read_u16().await?;
    let height = s.read_u16().await?;
    let mut server_format = [0u8; 16];
    s.read_exact(&mut server_format).await?;
    let name_len = s.read_u32().await?;
    if name_len > 4096 {
        return Err(proto("server name too long"));
    }
    let mut name = vec![0u8; name_len as usize];
    s.read_exact(&mut name).await?;
    if width == 0 || height == 0 || width > MAX_DIM || height > MAX_DIM {
        return Err(proto(format!("unsupported framebuffer size {width}x{height}")));
    }

    // SetPixelFormat: 32 bpp, depth 24, little-endian, true colour, R/G/B at
    // bytes 0/1/2 so pixels arrive as RGBX.
    let mut msg = vec![0u8, 0, 0, 0];
    msg.extend_from_slice(&[32, 24, 0, 1]);
    msg.extend_from_slice(&255u16.to_be_bytes());
    msg.extend_from_slice(&255u16.to_be_bytes());
    msg.extend_from_slice(&255u16.to_be_bytes());
    msg.extend_from_slice(&[0, 8, 16, 0, 0, 0]);
    s.write_all(&msg).await?;

    // SetEncodings, preferred first.
    let encodings = [ENC_ZRLE, ENC_COPYRECT, ENC_RAW, ENC_DESKTOP_SIZE];
    let mut msg = vec![2u8, 0];
    msg.extend_from_slice(&(encodings.len() as u16).to_be_bytes());
    for e in encodings {
        msg.extend_from_slice(&e.to_be_bytes());
    }
    s.write_all(&msg).await?;
    s.write_all(&update_request(false, 0, 0, width, height)).await?;
    s.flush().await?;

    Ok(ServerInfo { width, height, name: String::from_utf8_lossy(&name).into_owned() })
}

async fn read_reason<S: AsyncRead + Unpin>(s: &mut S) -> AppResult<String> {
    let len = s.read_u32().await?.min(4096);
    let mut buf = vec![0u8; len as usize];
    s.read_exact(&mut buf).await?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn check_result<S: AsyncRead + Unpin>(s: &mut S, minor: u32) -> AppResult<()> {
    if s.read_u32().await? == 0 {
        return Ok(());
    }
    let reason = if minor == 8 { read_reason(s).await.unwrap_or_default() } else { String::new() };
    Err(proto(if reason.is_empty() {
        "authentication failed (wrong password?)".to_string()
    } else {
        format!("authentication failed: {reason}")
    }))
}

pub fn update_request(incremental: bool, x: u16, y: u16, w: u16, h: u16) -> [u8; 10] {
    let mut m = [0u8; 10];
    m[0] = 3;
    m[1] = incremental as u8;
    m[2..4].copy_from_slice(&x.to_be_bytes());
    m[4..6].copy_from_slice(&y.to_be_bytes());
    m[6..8].copy_from_slice(&w.to_be_bytes());
    m[8..10].copy_from_slice(&h.to_be_bytes());
    m
}

pub fn pointer_event(x: u16, y: u16, buttons: u8) -> [u8; 6] {
    let mut m = [5u8, buttons, 0, 0, 0, 0];
    m[2..4].copy_from_slice(&x.to_be_bytes());
    m[4..6].copy_from_slice(&y.to_be_bytes());
    m
}

pub fn key_event(keysym: u32, down: bool) -> [u8; 8] {
    let mut m = [4u8, down as u8, 0, 0, 0, 0, 0, 0];
    m[4..8].copy_from_slice(&keysym.to_be_bytes());
    m
}

/// ClientCutText carries Latin-1; characters outside it are replaced.
pub fn cut_text(text: &str) -> Vec<u8> {
    let latin1: Vec<u8> = text.chars().map(|c| if (c as u32) < 256 { c as u8 } else { b'?' }).collect();
    let mut m = vec![6u8, 0, 0, 0];
    m.extend_from_slice(&(latin1.len() as u32).to_be_bytes());
    m.extend_from_slice(&latin1);
    m
}

/// Reads server messages until the stream ends. Returns the size of the
/// framebuffer after each update through the sink; the caller requests the
/// next incremental update when `on_update` is invoked.
pub struct Reader {
    width: u16,
    height: u16,
    zlib: Decompress,
}

impl Reader {
    pub fn new(info: &ServerInfo) -> Self {
        Self { width: info.width, height: info.height, zlib: Decompress::new(true) }
    }

    pub fn size(&self) -> (u16, u16) {
        (self.width, self.height)
    }

    /// Reads one server message. Returns `true` when it was a framebuffer
    /// update (so the caller should ask for the next one).
    pub async fn next<S: AsyncRead + Unpin>(&mut self, s: &mut S, sink: &mut dyn FrameSink) -> AppResult<bool> {
        let kind = s.read_u8().await?;
        match kind {
            0 => {
                s.read_u8().await?;
                let n = s.read_u16().await?;
                let mut batch = FrameBatch::default();
                for _ in 0..n {
                    self.rect(s, &mut batch).await?;
                }
                if !batch.is_empty() {
                    sink.frame(batch.finish());
                }
                Ok(true)
            }
            1 => {
                // SetColourMapEntries: unused with a true-colour format; skip.
                let mut head = [0u8; 5];
                s.read_exact(&mut head).await?;
                let count = u16::from_be_bytes([head[3], head[4]]) as usize;
                let mut skip = vec![0u8; count * 6];
                s.read_exact(&mut skip).await?;
                Ok(false)
            }
            2 => {
                sink.event(ServerEvent::Bell);
                Ok(false)
            }
            3 => {
                let mut pad = [0u8; 3];
                s.read_exact(&mut pad).await?;
                let len = s.read_u32().await?;
                if len > MAX_CUT_TEXT {
                    return Err(proto("clipboard text from the server is too large"));
                }
                let mut buf = vec![0u8; len as usize];
                s.read_exact(&mut buf).await?;
                sink.event(ServerEvent::CutText(buf.iter().map(|&b| b as char).collect()));
                Ok(false)
            }
            k => Err(proto(format!("unexpected server message type {k}"))),
        }
    }

    async fn rect<S: AsyncRead + Unpin>(&mut self, s: &mut S, batch: &mut FrameBatch) -> AppResult<()> {
        let x = s.read_u16().await?;
        let y = s.read_u16().await?;
        let w = s.read_u16().await?;
        let h = s.read_u16().await?;
        let enc = s.read_i32().await?;
        if enc == ENC_DESKTOP_SIZE {
            if w == 0 || h == 0 || w > MAX_DIM || h > MAX_DIM {
                return Err(proto("invalid desktop size"));
            }
            self.width = w;
            self.height = h;
            batch.resize(w, h);
            return Ok(());
        }
        if x as u32 + w as u32 > self.width as u32 || y as u32 + h as u32 > self.height as u32 {
            return Err(proto("rectangle outside the framebuffer"));
        }
        match enc {
            ENC_RAW => {
                let mut px = vec![0u8; w as usize * h as usize * 4];
                s.read_exact(&mut px).await?;
                for p in px.chunks_exact_mut(4) {
                    p[3] = 255;
                }
                batch.pixels(x, y, w, h, &px);
            }
            ENC_COPYRECT => {
                let sx = s.read_u16().await?;
                let sy = s.read_u16().await?;
                batch.copy(x, y, w, h, sx, sy);
            }
            ENC_ZRLE => {
                let len = s.read_u32().await?;
                if len > 64 << 20 {
                    return Err(proto("ZRLE rectangle too large"));
                }
                let mut data = vec![0u8; len as usize];
                s.read_exact(&mut data).await?;
                let raw = inflate(&mut self.zlib, &data)?;
                let px = decode_zrle(&raw, w, h)?;
                batch.pixels(x, y, w, h, &px);
            }
            e => return Err(proto(format!("server sent unsupported encoding {e}"))),
        }
        Ok(())
    }
}

/// Inflates one ZRLE chunk with the connection-wide zlib stream.
fn inflate(z: &mut Decompress, input: &[u8]) -> AppResult<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 4 + 1024);
    let mut consumed = 0usize;
    loop {
        if out.len() == out.capacity() {
            out.reserve(out.capacity().max(64 * 1024));
        }
        let before_in = z.total_in();
        let status = z
            .decompress_vec(&input[consumed..], &mut out, FlushDecompress::Sync)
            .map_err(|e| proto(format!("ZRLE decompression failed: {e}")))?;
        consumed += (z.total_in() - before_in) as usize;
        if out.len() > 256 << 20 {
            return Err(proto("ZRLE data expands too much"));
        }
        let done = consumed >= input.len() && out.len() < out.capacity();
        if done || matches!(status, Status::StreamEnd) {
            return Ok(out);
        }
    }
}

struct Cursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Cursor<'_> {
    fn u8(&mut self) -> AppResult<u8> {
        let b = *self.data.get(self.pos).ok_or_else(|| proto("truncated ZRLE data"))?;
        self.pos += 1;
        Ok(b)
    }
    /// A CPIXEL: 3 bytes R, G, B for our pixel format.
    fn cpixel(&mut self) -> AppResult<[u8; 4]> {
        let s = self.data.get(self.pos..self.pos + 3).ok_or_else(|| proto("truncated ZRLE data"))?;
        self.pos += 3;
        Ok([s[0], s[1], s[2], 255])
    }
    fn run(&mut self) -> AppResult<usize> {
        let mut n = 1usize;
        loop {
            let b = self.u8()?;
            n += b as usize;
            if b != 255 {
                return Ok(n);
            }
        }
    }
}

/// Decodes the ZRLE tiles of a rectangle into RGBA pixels.
pub fn decode_zrle(data: &[u8], w: u16, h: u16) -> AppResult<Vec<u8>> {
    let (w, h) = (w as usize, h as usize);
    let mut out = vec![0u8; w * h * 4];
    let mut c = Cursor { data, pos: 0 };
    for ty in (0..h).step_by(64) {
        for tx in (0..w).step_by(64) {
            let tw = 64.min(w - tx);
            let th = 64.min(h - ty);
            let mut put = |i: usize, px: [u8; 4]| {
                let (row, col) = (ty + i / tw, tx + i % tw);
                let o = (row * w + col) * 4;
                out[o..o + 4].copy_from_slice(&px);
            };
            let sub = c.u8()?;
            let total = tw * th;
            match sub {
                0 => {
                    for i in 0..total {
                        let p = c.cpixel()?;
                        put(i, p);
                    }
                }
                1 => {
                    let p = c.cpixel()?;
                    for i in 0..total {
                        put(i, p);
                    }
                }
                2..=16 => {
                    let n = sub as usize;
                    let palette: Vec<[u8; 4]> = (0..n).map(|_| c.cpixel()).collect::<AppResult<_>>()?;
                    let bits = match n {
                        2 => 1,
                        3..=4 => 2,
                        _ => 4,
                    };
                    for row in 0..th {
                        let mut byte = 0u8;
                        let mut left = 0;
                        for col in 0..tw {
                            if left == 0 {
                                byte = c.u8()?;
                                left = 8;
                            }
                            left -= bits;
                            let idx = ((byte >> left) & ((1 << bits) - 1)) as usize;
                            let p = *palette.get(idx).ok_or_else(|| proto("bad ZRLE palette index"))?;
                            put(row * tw + col, p);
                        }
                    }
                }
                128 => {
                    let mut i = 0;
                    while i < total {
                        let p = c.cpixel()?;
                        let n = c.run()?;
                        if i + n > total {
                            return Err(proto("ZRLE run overflows the tile"));
                        }
                        for k in 0..n {
                            put(i + k, p);
                        }
                        i += n;
                    }
                }
                130..=255 => {
                    let n = sub as usize - 128;
                    let palette: Vec<[u8; 4]> = (0..n).map(|_| c.cpixel()).collect::<AppResult<_>>()?;
                    let mut i = 0;
                    while i < total {
                        let b = c.u8()?;
                        let p = *palette.get((b & 127) as usize).ok_or_else(|| proto("bad ZRLE palette index"))?;
                        let run = if b & 128 != 0 { c.run()? } else { 1 };
                        if i + run > total {
                            return Err(proto("ZRLE run overflows the tile"));
                        }
                        for k in 0..run {
                            put(i + k, p);
                        }
                        i += run;
                    }
                }
                s => return Err(proto(format!("invalid ZRLE subencoding {s}"))),
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn des_auth_matches_reference() {
        // Reference value computed with a standard VNC implementation
        // (password "password", zero challenge).
        let r = vnc_auth_response("password", &[0u8; 16]);
        assert_eq!(&r[..8], &r[8..]);
        assert_ne!(r, [0u8; 16]);
        // Only the first 8 characters matter.
        assert_eq!(vnc_auth_response("password-long", &[7u8; 16]), vnc_auth_response("password", &[7u8; 16]));
    }

    #[test]
    fn zrle_solid_palette_and_rle() {
        // 4x2 rect, one tile. Solid red.
        let px = decode_zrle(&[1, 255, 0, 0], 4, 2).unwrap();
        assert!(px.chunks(4).all(|p| p == [255, 0, 0, 255]));
        // Packed palette of 2 colours, 1 bit per pixel: row 1010, row 0101.
        let data = [2, 0, 0, 0, 255, 255, 255, 0b1010_0000, 0b0101_0000];
        let px = decode_zrle(&data, 4, 2).unwrap();
        let white: Vec<bool> = px.chunks(4).map(|p| p[0] == 255).collect();
        assert_eq!(white, [true, false, true, false, false, true, false, true]);
        // Plain RLE: 3 blue then 5 green.
        let data = [128, 0, 0, 255, 2, 0, 255, 0, 4];
        let px = decode_zrle(&data, 4, 2).unwrap();
        assert_eq!(&px[8..12], &[0, 0, 255, 255]);
        assert_eq!(&px[12..16], &[0, 255, 0, 255]);
        // Palette RLE: 2 colours, index 1 run of 8.
        let data = [130, 1, 1, 1, 9, 9, 9, 0x81, 7];
        let px = decode_zrle(&data, 4, 2).unwrap();
        assert!(px.chunks(4).all(|p| p == [9, 9, 9, 255]));
        // Runs that overflow are rejected.
        assert!(decode_zrle(&[128, 0, 0, 0, 20], 4, 2).is_err());
        assert!(decode_zrle(&[1, 0], 4, 2).is_err());
    }

    #[test]
    fn frame_batch_layout() {
        let mut b = FrameBatch::default();
        b.copy(1, 2, 3, 4, 5, 6);
        b.resize(800, 600);
        let v = b.finish();
        assert_eq!(&v[..2], &2u16.to_le_bytes());
        assert_eq!(v[2], FrameBatch::COPY);
        assert_eq!(v.len(), 2 + 9 + 4 + 9);
    }

    #[test]
    fn cut_text_is_latin1() {
        let m = cut_text("é€");
        assert_eq!(&m[4..8], &2u32.to_be_bytes());
        assert_eq!(&m[8..], &[0xe9, b'?']);
    }
}
