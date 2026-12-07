//! Process-per-app spike: one app per OS process, supervised by the host.
//!
//! The host keeps its tokio workers for HTTP/auth/DB and awaits IPC; the guest
//! runs in this process, so a CPU-bound or failing app never pins a host
//! worker. The supervisor owns the FIFO queue and restarts the worker on
//! failure; the host process survives.
//!
//! Phase 0 only tunnels `describe` and `handle-request`. Host imports still run
//! against a local `RealHostApi` over an in-memory database; the next phase
//! replaces that with the RPC proxy to the host so authorization stays
//! centralized.

pub mod cgroup;
pub mod host_rpc;
pub mod metrics;
pub mod protocol;
pub mod registry;
pub mod remote;
pub mod sandbox;
pub mod supervisor;
pub mod worker;
