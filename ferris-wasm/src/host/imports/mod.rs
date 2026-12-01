//! WIT import bridges, one or more files per contract interface.
//!
//! Every imported interface generates its own `Host` trait; [`HostState`]
//! implements all of them and forwards each call into the single
//! [`HostApi`](crate::host::HostApi). One file per concern keeps a service
//! change at one seam:
//!
//! - `data` — documents, naming series, schema metadata;
//! - `schema` — the full `DocType` declaration escape hatch;
//! - `http` — outbound calls;
//! - `streams` — byte streams (WebSocket, TCP, TLS);
//! - `datagrams` — UDP and raw/ICMP sockets;
//! - `dns` — authoritative zones;
//! - `events` — pubsub and notifications;
//! - `platform` — identity, permissions, grants, features, context and log;
//! - `config` / `cache` — the app's own key/value stores;
//! - `jobs` — schedules and one-shot jobs;
//! - `pki` — certificates the host CA signs;
//! - `process` — programs the host runs;
//! - `markers` — the data-only `types` and descriptor interfaces.
//!
//! Every bridge calls `HostState::require(capability)` before it touches a
//! service, so an ungranted call is the typed `permission-denied` variant
//! rather than a silently restricted one.

use crate::ferris::framework::types::Error as WitError;

mod cache;
mod config;
mod data;
mod datagrams;
mod dns;
mod events;
mod http;
mod jobs;
mod markers;
mod pki;
mod platform;
mod process;
mod schema;
mod streams;

/// Classify a host-service failure into the WIT `types.error` variant.
///
/// Every bridge is an `async fn` driven by the component model as a real
/// future, so the only thing left to do once a service answers is the one-time
/// mapping from the host's `anyhow` taxonomy to the guest's typed error.
pub(super) fn classify<T>(result: anyhow::Result<T>) -> Result<T, WitError> {
    result.map_err(|e| crate::host::to_wit_error(&e))
}

/// The guest-facing form of a bridge-shape refusal (`unsupported` /
/// `unimplemented`).
pub(super) fn bridge(error: crate::host::BridgeError) -> WitError {
    crate::host::to_wit_error(&anyhow::Error::from(error))
}

#[cfg(test)]
mod tests {
    use crate::host::{HostState, NullHost};
    use std::sync::Arc;

    fn assert_send<T: Send>(_: T) {}

    /// The world's imports are real futures now, and wasmtime drives them on
    /// the call's fiber — which may resume on another worker thread. A future
    /// that stopped being `Send` (a `parking_lot` guard held across an `await`,
    /// an `Rc` reached through the store) would fail to compile here rather
    /// than at the first guest call.
    #[test]
    fn every_import_future_is_send() {
        let mut state = HostState::new(Arc::new(NullHost));
        assert_send(crate::ferris::framework::platform::Host::context(
            &mut state,
        ));
        assert_send(crate::ferris::framework::platform::Host::current_user(
            &mut state,
        ));
        assert_send(crate::ferris::framework::schema::Host::declare_doctype(
            &mut state,
            "{}".to_string(),
        ));
    }
}
