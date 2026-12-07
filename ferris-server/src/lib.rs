//! Ferris unified server.
//!
//! Binds a single address and serves the subsystems selected by the
//! [`ServerRoles`]: REST API, the Solid Desk SPA, realtime socket.io, plus the
//! worker/scheduler roles (background handlers run in [`background`]).
//!
//! # Compile-time features
//!
//! Every vertical is a Cargo feature (see `ferris-server/Cargo.toml`): a build
//! without it does not link the crate, mount its routes or start its role.
//! `--no-default-features --features api` is a REST-only server;
//! `--no-default-features --features api,cms` serves the public website alone;
//! `web` adds the Desk SPA (and implies `cms`); `default` is every vertical the
//! framework has shipped.
//!
//! Two gates decide what a process actually serves, and they are deliberately
//! different layers:
//!
//! * **compile time** — the feature does not exist in the binary. Modules and
//!   their dependencies are behind `#[cfg(feature = …)]`, so the API-only build
//!   links no wasmtime and no broker client.
//! * **run time** — `[features]` in the config (`ferris_core::FeatureFlags`).
//!   `false` removes a subsystem that *was* compiled in; [`server::gate_roles`]
//!   turns that into "the role does not start".
//!
//! A `[features]` flag that asks for something the binary was not built with is
//! a boot error, never a silent no-op — see
//! [`server::validate_compiled_features`]. [`host_features`] is the single
//! source of truth for "what was compiled", published process-wide for the WIT
//! `platform::features` import and `ferris doctor`.

#![recursion_limit = "512"]

pub mod app_hooks;
#[cfg(feature = "scheduler")]
pub mod app_schedules;
#[cfg(feature = "jobs")]
pub mod background;
pub mod catalog;
pub mod client_identity;
pub mod doctypes;
pub mod form_tour_hooks;
pub mod host_features;
pub mod observability;
pub mod pki;
#[cfg(feature = "wasm")]
pub mod plugin_net;
#[cfg(feature = "wasm")]
pub mod plugin_process;
pub mod process_hooks;
pub mod request_context;
pub mod roles;
pub mod router;
pub mod server;
pub mod shutdown;
#[cfg(feature = "wasm")]
pub mod sse;
pub mod tls;
pub mod workspaces;

pub use client_identity::{PluginClientIdentity, current_client_identity, with_client_identity};
pub use ferris_core::host_features::HostFeatures;
pub use request_context::{bind_request_context, current_request_headers, with_request_headers};
pub use roles::{ServerRole, ServerRoles};
pub use router::build_router;
pub use server::{Server, ServerSettings};
pub use tls::{
    CertificateRevocation, ClientIdentity, CombinedRevocation, TlsClientInfo, TlsListener,
    build_server_config,
};

/// One process-wide lock for the tests that mutate process-wide state.
///
/// The schema registry, the permission engine and the script hook registry are
/// globals with no per-test reset. Each test module used to keep a private
/// mutex that could not see the others; a test binary that installs from two
/// threads reads the other test's policies. Every such test takes this lock for
/// the whole body instead, so ordering no longer matters.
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
