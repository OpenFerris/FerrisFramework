//! WIT import bridges, one or more files per contract interface.
//!
//! Every imported interface generates an empty `Host` trait plus a
//! `HostWithStore<T>` trait for its async functions. The linker projects the
//! store data through `HasSelf<HostState>`, and that projection implements
//! `HostWithStore<T>` for every interface, forwarding each call into the single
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
//! rather than a silently restricted one. That check and every other read of
//! the store data happen inside [`with_state`], because an async import cannot
//! hold the accessor's borrow across an `await`.

use crate::ferris::framework::types::Error as WitError;
use crate::host::{HostApi, HostState};
use wasmtime::component::{Accessor, HasSelf};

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

/// The owned half of an import call: what the awaited part may keep.
///
/// The WIT imports are `async func`, so the generated trait hands the bridge an
/// [`Accessor`] instead of `&mut HostState`. The store borrow it projects lives
/// only inside [`Accessor::with`]: it cannot outlive the closure, and keeping
/// the store borrowed across the service call would block every other task
/// sharing the instance. A bridge therefore does every capability check and
/// local staging inside that closure and takes these two owned handles out of
/// it for the awaited call.
pub(super) struct Call {
    api: std::sync::Arc<dyn HostApi>,
    plugin: String,
}

impl Call {
    /// The shared framework services behind the calling instance.
    pub(super) fn api(&self) -> &std::sync::Arc<dyn HostApi> {
        &self.api
    }

    /// The calling app's name, the namespace every service call carries.
    pub(super) fn plugin(&self) -> &str {
        &self.plugin
    }
}

impl HostState {
    /// Snapshot the owned half of a bridge call.
    pub(super) fn call(&self) -> Call {
        Call {
            api: self.api().clone(),
            plugin: self.plugin_name().to_string(),
        }
    }
}

/// Run the synchronous half of an import against the store data.
///
/// This is the one place a bridge touches [`HostState`]: capability checks,
/// secret/config lookups, `describe()` staging and the TLS resolution all
/// happen here, and only the values the closure returns (usually a [`Call`])
/// may cross the `.await` that follows.
pub(super) fn with_state<T, R>(
    accessor: &Accessor<T, HasSelf<HostState>>,
    f: impl FnOnce(&mut HostState) -> R,
) -> R
where
    T: 'static,
{
    accessor.with(|mut access| f(access.get()))
}

#[cfg(test)]
mod tests {
    use crate::host::{HostState, NullHost};
    use std::sync::Arc;

    /// The world's imports are async WIT functions, so the linker projects the
    /// store data through `HasSelf<HostState>` and every imported interface's
    /// `HostWithStore` must be implemented for that projection. The trait's
    /// methods return `impl Future + Send`, so this bound also proves each
    /// bridge future stays `Send` — a `parking_lot` guard or an `Rc` held
    /// across an `await` would fail here rather than at the first guest call.
    #[test]
    fn the_linker_projection_implements_every_async_import() {
        fn assert_imports<T>()
        where
            T: 'static,
            wasmtime::component::HasSelf<HostState>:
                crate::ferris::framework::cache::HostWithStore<T>
                    + crate::ferris::framework::config::HostWithStore<T>
                    + crate::ferris::framework::data::HostWithStore<T>
                    + crate::ferris::framework::datagrams::HostWithStore<T>
                    + crate::ferris::framework::dns::HostWithStore<T>
                    + crate::ferris::framework::events::HostWithStore<T>
                    + crate::ferris::framework::http::HostWithStore<T>
                    + crate::ferris::framework::jobs::HostWithStore<T>
                    + crate::ferris::framework::pki::HostWithStore<T>
                    + crate::ferris::framework::platform::HostWithStore<T>
                    + crate::ferris::framework::process::HostWithStore<T>
                    + crate::ferris::framework::schema::HostWithStore<T>
                    + crate::ferris::framework::streams::HostWithStore<T>,
        {
        }
        assert_imports::<HostState>();
        // A host built by a tool or a test has the same bridges as a plugin's.
        let _ = HostState::new(Arc::new(NullHost));
    }
}
