//! Serial console sessions (serialport crate; blocking I/O on its own threads).

use std::io::{Read, Write};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::mpsc;

use super::{ConnectionStatus, OutputSink, TermInput, TerminalEvent, Utf8Decoder};
use crate::error::{AppError, AppResult};

pub const BAUD_RATES: [u32; 12] = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfo {
    pub name: String,
    pub description: Option<String>,
}

pub fn list_ports() -> Vec<SerialPortInfo> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| {
            let description = match p.port_type {
                serialport::SerialPortType::UsbPort(u) => {
                    Some(u.product.unwrap_or_else(|| format!("USB {:04x}:{:04x}", u.vid, u.pid)))
                }
                serialport::SerialPortType::BluetoothPort => Some("Bluetooth".into()),
                serialport::SerialPortType::PciPort => Some("PCI".into()),
                serialport::SerialPortType::Unknown => None,
            };
            SerialPortInfo { name: p.port_name, description }
        })
        .collect()
}

pub fn validate_port(name: &str) -> AppResult<()> {
    let ok = if cfg!(windows) {
        name.to_ascii_uppercase().starts_with("COM") && name[3..].chars().all(|c| c.is_ascii_digit()) && name.len() > 3
            || name.starts_with(r"\\.\COM")
    } else {
        name.starts_with("/dev/") && !name.contains("..")
    };
    if ok {
        Ok(())
    } else {
        Err(AppError::Validation(format!("'{name}' is not a serial port name")))
    }
}

pub fn start(port: &str, baud: u32, sink: OutputSink) -> AppResult<mpsc::UnboundedSender<TermInput>> {
    validate_port(port)?;
    if !BAUD_RATES.contains(&baud) {
        return Err(AppError::Validation(format!("unsupported baud rate {baud}")));
    }
    let mut reader = serialport::new(port, baud)
        .timeout(Duration::from_millis(100))
        .open()
        .map_err(|e| AppError::Terminal(format!("cannot open {port}: {e}")))?;
    let mut writer = reader.try_clone().map_err(|e| AppError::Terminal(e.to_string()))?;
    let (tx, mut rx) = mpsc::unbounded_channel::<TermInput>();
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    let wstop = stop.clone();
    std::thread::spawn(move || {
        while let Some(m) = rx.blocking_recv() {
            match m {
                TermInput::Data(d) => {
                    if writer.write_all(&d).is_err() {
                        break;
                    }
                }
                TermInput::Resize { .. } => {}
                TermInput::Close => break,
            }
        }
        wstop.store(true, std::sync::atomic::Ordering::Relaxed);
    });

    sink(TerminalEvent::Status { status: ConnectionStatus::Connected, message: Some(format!("{port} @ {baud} baud")) });
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut dec = Utf8Decoder::default();
        let mut error = None;
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            match reader.read(&mut buf) {
                Ok(0) => {}
                Ok(n) => {
                    let s = dec.decode(&buf[..n]);
                    if !s.is_empty() {
                        sink(TerminalEvent::Data { data: s });
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => {
                    error = Some(e.to_string());
                    break;
                }
            }
        }
        let (status, message) = match error {
            Some(e) => (ConnectionStatus::Error, Some(e)),
            None => (ConnectionStatus::Disconnected, None),
        };
        sink(TerminalEvent::Status { status, message });
        sink(TerminalEvent::Exit { code: None });
    });
    Ok(tx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_names() {
        if cfg!(windows) {
            assert!(validate_port("COM3").is_ok());
            assert!(validate_port("C:\\x").is_err());
        } else {
            assert!(validate_port("/dev/ttyUSB0").is_ok());
            assert!(validate_port("/dev/../etc/passwd").is_err());
            assert!(validate_port("ttyUSB0").is_err());
        }
    }
}
