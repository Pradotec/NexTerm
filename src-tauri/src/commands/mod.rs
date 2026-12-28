//! Strongly-typed IPC surface exposed to the frontend. Only the commands
//! registered in `lib.rs` are callable; every input is validated in Rust.

pub mod audit;
pub mod credentials;
pub mod files;
pub mod folders;
pub mod history;
pub mod logs;
pub mod maintenance;
pub mod mobaxterm;
pub mod mounts;
pub mod network;
pub mod putty;
pub mod remote;
pub mod sessions;
pub mod settings;
pub mod snippets;
pub mod system;
pub mod terminal;
pub mod tools;
pub mod window;
