//! Hot-swappable plugin store backing `ferris dev`.
//!
//! Split by concern: `registry` owns the store struct and the name → app-pool
//! map, `prepared` keeps each app's compiled component for reloads and trap
//! recovery, `load` publishes a component atomically, `describe` reads what an
//! app declares, `requests` forwards HTTP/stream/job/UI calls, `doctypes`
//! registers the app's durable DocTypes and lifecycle hooks, `events` owns the
//! deferred event dispatch, `outbox` persists those events so a busy, slow or
//! trapped guest cannot lose them, `hooks` adapts a store call to an engine
//! hook, and `recovery` replaces the instances a trap poisoned.
//!
//! Every app is served by a [`crate::PluginPool`] of one or more live
//! instances (`RuntimeConfig::instances_per_app`, plus a per-app override). One
//! instance is the historical behaviour; N instances let N calls of the same
//! app run in parallel. The pool picks the least-busy instance per call and
//! pins a live stream to one instance for the life of the stream.

mod describe;
mod doctypes;
mod events;
mod hooks;
mod load;
mod metrics;
mod outbox;
mod prepared;
mod recovery;
mod registry;
mod requests;
mod virtual_provider;

pub use outbox::{AppEventOutboxStats, EventOutboxRow, EventOutboxSnapshot};
pub use registry::PluginStore;

#[cfg(test)]
mod tests;
