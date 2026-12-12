#![allow(unused_crate_dependencies)]

//! Ferris WASM — shared component runtime for app plugins.
//!
//! A single [`SharedRuntime`] owns one `wasmtime::Engine`, so **every** app
//! plugin shares the same compiler, signal stack arena and tunables. That
//! avoids the cost (and memory) of one runtime per plugin, keeps dispatch
//! overhead flat as plugins grow, and lets the host enforce uniform safety
//! limits (epoch interrupts, memory/stack caps, backtraces off).
//!
//! The app contract lives in `wit/ferris.wit` (`ferris:framework@0.4.0`): a
//! package of **sixteen** interfaces — `types`, `data`, `http`,
//! `streams`, `datagrams`, `dns`, `platform`, `config`, `cache`, `jobs`, `pki`,
//! `process`, `events`, `descriptor-ui`, `descriptor-network` and
//! `descriptor`. The `ferris-app` world imports fourteen of them and exports
//! nine (`describe`, `handle-request`, `doctype-event`, `handle-stream`,
//! `handle-stream-event`, `handle-datagram`, `handle-job`,
//! `ui-asset`, `ui-widget`) the host calls. `describe()` returns
//! `descriptor { capabilities, declarations, version }`, a flat list of
//! `declaration` variants the host projects by kind. `DocType` metadata and the rest of
//! the durable metadata are files under the app's world, not declarations.
//! See [`Plugin`] and [`PluginStore`].
//!
//! The sandbox is explicit: every import goes through a [`Capability`] grant
//! ([`GrantSet`]), and a call outside the effective grant is the typed
//! `permission-denied` variant instead of a silently restricted one. Each app
//! owns a world (`plugins/<app>/`, mounted at `/world`) and an inheritable
//! method chain; the WIT header is the reference.
//!
//! The contract is static even though the host is modular: the running binary
//! says what it actually compiled through [`HostFeatures`]
//! (`platform.features()`), and a call into an absent surface answers the
//! typed `unsupported` failure.

mod budget;
mod component;
pub mod descriptor;
mod error;
pub mod host;
mod host_impl;
mod http;
mod metrics;
mod plugin;
mod runtime;
mod sandbox;
pub mod service_identity;
pub(crate) mod setup;
mod store;
pub mod tls;
pub mod trust;

mod linkers;

pub use budget::{CallBudgets, CallKind, EpochBudget};
pub use component::{ensure_component, is_component, load_component};
pub use error::PluginErrorKind;
pub use error::WasmError;
pub use host::{
    Capability, CertUsage, DnsRecord, DnsRecordType, DnsSoa, DnsZone, DocAggregateRow,
    DocAggregateSpec, DocFilter, DocOp, DocRecord, ExecutionContext, GrantSet, HostApi,
    HostFeatures, HostState, JobState, ListDocsQuery, ListenerTransport, MethodResolver,
    NotificationSender, NullHost, OutboundHttpRequest, OutboundHttpResponse, OutboundPolicy,
    OutboundStreamSpec, OutboundTls, PkiProvider, ProcessOutput, ProcessService, ProcessSpec,
    RawSpec, RawTransport, RealtimeBroadcaster, Request, RequestContext, Response, ScheduleInfo,
    SchemaDoctypeMeta, SchemaFieldMeta, SmsPort, SmsReceipt, StreamInfo, StreamListenerSpec,
    StreamService, TlsProtocol, UdpListenerSpec, UdpSpec, UserContext, WriteDisposition,
    host_features, host_has_feature, method_resolver, notification_sender, pki_provider,
    process_service, realtime_broadcaster, set_method_resolver, set_notification_sender,
    set_pki_provider, set_process_service, set_realtime_broadcaster, set_sms_port,
    set_stream_service, sms_port, stream_service, wit_client_identity,
};
pub use host_impl::{
    CONFIG_TABLE, RealHostApi, RealHostState, SmsWebhookConfig, WebhookSms, config_table_columns,
    config_table_ddl, install_sms_from_env,
};
pub use http::sanitize_response_headers;
pub use metrics::{
    AppMetrics, AppMetricsSnapshot, ExportMetrics, MetricsSnapshot, MetricsTotals,
    ProcessAppMetrics,
};
// The P3 lowering helpers are used by the `p3_wasi` integration test; the
// module stays private and these three names are the deliberate surface.
pub use plugin::{add_selective_wasi_p3, drain_response, lower_request};

pub use plugin::{
    APP_INSTALL_ROUTE_ID, APP_MIGRATE_ROUTE_ID, APP_UNINSTALL_ROUTE_ID, InstanceLease,
    LifecycleHook, PLUGIN_ROUTE_ID, Plugin, PluginPool, VIRTUAL_FIELD_ROUTE_ID,
    VIRTUAL_FIELDS_ROUTE_ID, VIRTUAL_ROUTE_ID, dispatch_on_fresh_thread, lifecycle_request,
};
pub use runtime::{CACHE_DIR_ENV, RuntimeConfig, SharedRuntime, StreamLimits};
pub use service_identity::{ServiceIdentity, service_user, service_user_id};
pub use store::{AppEventOutboxStats, EventOutboxRow, EventOutboxSnapshot, PluginStore};
// Publisher trust: the signed manifest and the operator's key/grant sets. The
// public `GrantSet` above is the runtime capability set; the operator approval
// is exported as `OperatorGrantSet` to keep the two meanings apart.
pub use trust::{
    AppManifest as TrustManifest, GrantSet as OperatorGrantSet, PublisherKey, TrustStore,
};

// Bindings generated from `wit/ferris.wit` at compile time. The world
// (`ferris-app`) defines the exports every plugin must provide and the
// imports the host must satisfy.
//
// The contract declares every import and every world export `async func`, and
// the bindgen options lift both directions asynchronously so wasmtime runs each
// call as a concurrent guest task instead of parking a worker in `block_on`.
// A guest therefore implements the nine exports as `async fn` and awaits the
// imports; the async lift is part of the contract, not a host-side switch.
//
// The expansion lives in a private module so the generated boundary records do
// not take the crate-root names: `types.request`/`types.response` carry
// `stream<u8>` bodies and are only meaningful inside a locked store, while
// `ferris_wasm::{Request, Response}` is the host-facing pair with `Vec<u8>`
// bodies that callers can construct without a store. The items below re-export
// the rest of the generated surface under its historical names.
mod bindings {
    wasmtime::component::bindgen!({
        path: "wit/ferris.wit",
        world: "ferris-app",
        imports: { default: async },
        exports: { default: async },
    });
}

// The WIT package namespace (`ferris::framework::…`) keeps every path working
// exactly as it did when the expansion was at the crate root.
pub use bindings::ferris;
pub use bindings::{Descriptor, Error, FerrisApp, FerrisAppIndices, FerrisAppPre, StreamEvent};

// The generated `bindings::{Request, Response}` aliases are deliberately not
// re-exported: the boundary adapter in `plugin::stream` converts the host pair
// under `ferris_wasm::{Request, Response}` on the way in and back on the way
// out.
pub use crate::descriptor::MethodSpec;
pub use crate::ferris::framework::data::{
    AggregateRow, AggregateSpec, Document, Filter, OpKind, Query, Sort, WriteOp,
};
pub use crate::ferris::framework::dns::{Record as DnsWireRecord, Zone as DnsWireZone};
pub use crate::ferris::framework::platform::User;
pub use crate::ferris::framework::streams::{ConnectSpec, StreamInfo as WitStreamInfo};
pub use crate::ferris::framework::types::{
    ClientAuth, ClientIdentity, HttpPolicy, RedirectPolicy, RouteAuth, StreamListen,
    StreamTransport, TlsClient, TlsMaterial, TlsServer, TlsVersion,
};
// The outbound HTTP request record lives in `ferris::framework::http::Request`.

/// Resolve the built WASM probes for the unit tests (see `tests/support`).
#[cfg(test)]
pub(crate) mod test_support;

/// One process-wide lock for the tests that mutate process-wide state.
///
/// The permission engine and the `User Permission` source are globals with no
/// per-test reset. A test binary that installs them from two threads reads the
/// other test's policies, so every such test takes this lock for the whole
/// body instead of keeping a private mutex nothing else can see.
#[cfg(test)]
pub(crate) mod test_scope {
    use std::cell::Cell;
    use std::sync::{Mutex, MutexGuard, PoisonError};

    static PROCESS: Mutex<()> = Mutex::new(());

    thread_local! {
        /// How many scopes this thread holds. A test that nests two fixtures
        /// takes the process lock once instead of deadlocking on a
        /// non-reentrant mutex.
        static DEPTH: Cell<usize> = const { Cell::new(0) };
    }

    /// A held scope; the outermost `lock()` owns the real mutex.
    pub(crate) struct ScopeGuard {
        // Held for its `Drop`; never read.
        _guard: Option<MutexGuard<'static, ()>>,
    }

    impl Drop for ScopeGuard {
        fn drop(&mut self) {
            DEPTH.with(|depth| depth.set(depth.get().saturating_sub(1)));
        }
    }

    /// Hold the process-wide test lock until the returned guard is dropped.
    pub(crate) fn lock() -> ScopeGuard {
        let depth = DEPTH.with(|depth| {
            let current = depth.get();
            depth.set(current + 1);
            current
        });
        let guard = (depth == 0).then(|| PROCESS.lock().unwrap_or_else(PoisonError::into_inner));
        ScopeGuard { _guard: guard }
    }
}
