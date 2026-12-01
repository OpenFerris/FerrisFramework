//! Load-time inspection of untrusted wasm artifacts.
//!
//! The scanner here is deliberately independent of [`crate::plugin`] and the
//! runtime: it answers questions about a byte slice **before** anything is
//! compiled or instantiated. Integration (choosing an engine, enforcing a cap)
//! belongs to the caller.

pub mod shared_memory;

pub use shared_memory::{ComponentThreads, SharedMemoryScanError, scan_component};
