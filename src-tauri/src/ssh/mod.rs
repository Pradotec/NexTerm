//! SSH engine built on `russh` (pure Rust, no OpenSSH dependency).
//!
//! Security properties:
//! * Host keys are verified against NexTerm's known-hosts store. Unknown
//!   keys abort the connection and are reported to the UI, which must get an
//!   explicit user decision before retrying. Changed keys are refused.
//! * Secrets are resolved from the OS vault right before authentication and
//!   are dropped as soon as the handshake completes.

pub mod client;
pub mod config;
pub mod keys;
pub mod mosh;
pub mod x11;

pub use client::*;
