//! Trap recovery: replace a poisoned instance without disturbing the pool.
//!
//! A trap poisons one `wasmtime::Store`; with N instances only that slot is
//! rebuilt. The failing call still returns its typed error, and the other
//! instances keep serving throughout.

use std::sync::Arc;

use tracing::{error, warn};

use super::registry::PluginStore;

impl PluginStore {
    /// Surface a guest call's error, first replacing the poisoned instance.
    ///
    /// A trap leaves the `wasmtime::Store` poisoned: wasmtime refuses to re-enter
    /// that instance, so every later call fails with `cannot enter component
    /// instance` and the store would stay wedged for the rest of the process.
    /// When the component bytes are known ([`Self::remember`]), a trap here
    /// recompiles the affected instance and replaces it in the app's pool before
    /// the error reaches the caller; the failing call itself still returns its
    /// error. `plugin` is the app the call went to, so only that app is rebuilt
    /// (SRV17).
    pub(super) async fn guard_trap<T>(
        &self,
        res: std::result::Result<T, crate::WasmError>,
        plugin: &str,
    ) -> std::result::Result<T, crate::WasmError> {
        // An epoch interrupt is also a wasm trap and leaves the component
        // store poisoned (`StoreOpaque::set_trapped`), so a timed-out instance
        // needs the same fresh instance a genuine trap gets. The typed error is
        // returned either way; recovery only decides whether the next call can
        // be served.
        if matches!(
            &res,
            Err(crate::WasmError::Trap { .. } | crate::WasmError::Timeout { .. })
        ) {
            if self.runtime.config().fail_fast {
                // All-or-nothing: a poisoned instance is not replaced. The
                // process is the unit of failure, so the external supervisor
                // (systemd/k8s) restarts the whole deployment. This is the
                // price of running with no resource quotas: a guest bug is a
                // process bug, never a silently degraded app.
                if let Err(error) = &res {
                    error!(
                        plugin = %plugin,
                        error = %error,
                        "guest trap under fail-fast: aborting the process"
                    );
                }
                std::process::abort();
            }
            self.recover_after_trap(plugin).await;
        }
        res
    }

    /// Rebuild every poisoned instance of the app registered under `name`.
    ///
    /// Only the slots a trap poisoned are replaced: a healthy instance keeps its
    /// guest memory, its live stream state and its warm caches, so one failing
    /// request does not reset the whole app. The replacement is **described
    /// before it is published** — from the pool's cached declaration when the
    /// app had described itself, otherwise by running the candidate's own
    /// `describe()`. A trap resets every per-instance enforcement fact (grants,
    /// pubsub subscriptions, secret config keys, the network surface), so a
    /// candidate that cannot describe itself is not published at all: the pool
    /// keeps the poisoned slot (whose calls already fail with a typed trap) and
    /// returns `false`, which is strictly safer than serving with enforcement
    /// reset.
    ///
    /// The live stream state (registry, mTLS identity, carry-over buffers) moves
    /// from the poisoned instance to its replacement. Virtual `DocType`/field
    /// providers are bound to the **pool**, not to one store, so they keep
    /// working without re-running the schema work.
    ///
    /// Returns `false` — logging why — when there is no remembered source, a
    /// rebuild fails, or a rebuilt component cannot describe itself.
    pub(super) async fn recover_after_trap(&self, name: &str) -> bool {
        let Some(pool) = self.get(name) else {
            return false;
        };
        // Two concurrent calls can trap the same instance; the first rebuilding
        // pass must not be duplicated by the second.
        let _guard = pool.lock_recovery().await;
        let poisoned = pool.poisoned_instances();
        if poisoned.is_empty() {
            return false;
        }
        let remembered = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(name)
            .cloned();
        let Some(bytes) = remembered else {
            warn!(plugin = %name, "wasm trap but no remembered component source; cannot recover");
            return false;
        };

        let mut recovered = true;
        for (index, previous) in poisoned {
            let candidate = match self
                .compile_one(&bytes, name, Arc::clone(pool.metrics()))
                .await
            {
                Ok(candidate) => candidate,
                Err(e) => {
                    error!(plugin = %name, error = %e, "failed to rebuild plugin after trap");
                    recovered = false;
                    continue;
                }
            };
            if let Err(e) = self.describe_candidate(&pool, &candidate).await {
                error!(
                    plugin = %name,
                    error = %e,
                    "rebuilt plugin failed to describe itself; keeping the trapped instance"
                );
                recovered = false;
                continue;
            }
            // `ferris dev` has no `grants.toml` to re-read: re-apply the same
            // manifest approval to the rebuilt instance, or the next call after
            // a trap would deny every specific capability.
            if self.dev_trust_declared() {
                candidate
                    .approve_declared_grants_with_hosts(pool.declared_http_hosts())
                    .await;
            }
            candidate.adopt_host_state_from(&previous).await;
            if pool.replace_instance(index, &previous, candidate) {
                warn!(
                    plugin = %name,
                    slot = index,
                    "recovering from wasm trap: replacing the poisoned instance"
                );
            }
        }
        recovered
    }

    /// Install the app's declaration on a recovery candidate without a guest
    /// call when the pool already knows it.
    async fn describe_candidate(
        &self,
        pool: &std::sync::Arc<crate::PluginPool>,
        candidate: &crate::Plugin,
    ) -> std::result::Result<(), crate::WasmError> {
        if let Some(described) = pool.cached_descriptor() {
            return candidate.apply_descriptor(&described).await;
        }
        let described = candidate.describe().await?;
        pool.remember_description(&described);
        Ok(())
    }
}
