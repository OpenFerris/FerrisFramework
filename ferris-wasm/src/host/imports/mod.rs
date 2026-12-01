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

/// Drive a host-service future from a synchronous import callback.
///
/// The component model calls imports synchronously while the guest is running,
/// so the bridge parks on the current tokio runtime; the service errors are
/// classified into the WIT `types.error` variant exactly once, here.
pub(super) fn block_on<T>(
    future: impl std::future::Future<Output = anyhow::Result<T>>,
) -> Result<T, WitError> {
    let runtime = tokio::runtime::Handle::current();
    runtime
        .block_on(future)
        .map_err(|e| crate::host::to_wit_error(&e))
}
