//! Trap recovery: replace a poisoned instance with a fresh one.

use tracing::{error, warn};

use super::registry::PluginStore;

impl PluginStore {
    /// Surface a guest call's error, first replacing a trapped instance.
    ///
    /// A trap leaves the `wasmtime::Store` poisoned: wasmtime refuses to re-enter
    /// that instance, so every later call fails with `cannot enter component
    /// instance` and the store would stay wedged for the rest of the process.
    /// When the component bytes are known ([`Self::remember`]), a trap here
    /// recompiles and publishes a fresh instance before the error reaches the
    /// caller; the failing call itself still returns its error. `plugin` is the
    /// app the call went to, so only that app is rebuilt (SRV17).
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
            self.recover_after_trap(plugin).await;
        }
        res
    }

    /// Rebuild the app registered under `name` and publish it, after a trap
    /// poisoned its instance.
    ///
    /// The replacement is **described before it is published**. A trap resets
    /// every per-instance enforcement fact — grants, pubsub subscriptions,
    /// secret config keys, the network surface — but publishing a
    /// primordial-only instance silently dropped all of them: every specific
    /// capability was denied while `may_publish` failed open and a secret key
    /// became readable. So a candidate that cannot describe itself is not
    /// published at all: the store keeps the poisoned instance (whose every
    /// call already fails with a typed trap) and returns `false`, which is
    /// strictly safer than serving with the enforcement reset.
    ///
    /// On success the virtual `DocType`/field providers are rebound to the new
    /// instance without re-running the schema work, and the live stream state
    /// (registry, mTLS identity, carry-over buffers) moves from the poisoned
    /// instance to the candidate. Returns `false` — logging why — when there is
    /// no remembered source, the rebuild fails, or the rebuilt component cannot
    /// describe itself.
    pub(super) async fn recover_after_trap(&self, name: &str) -> bool {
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
        let plugin = match self.compile(&bytes, name).await {
            Ok(plugin) => plugin,
            Err(e) => {
                error!(plugin = %name, error = %e, "failed to rebuild plugin after trap");
                return false;
            }
        };
        // `describe` installs grants/subscriptions/secret keys/network and
        // fills the description cache. DocTypes are app metadata (registered
        // from the app's files), so they survive the instance unchanged.
        if let Err(e) = plugin.describe().await {
            error!(
                plugin = %name,
                error = %e,
                "rebuilt plugin failed to describe itself; keeping the trapped instance"
            );
            return false;
        }
        // Schema and hooks are properties of the app, not of one instance, so
        // only the process-wide provider bindings are refreshed here.
        if let Err(e) = self.rebind_virtual_of(&plugin) {
            error!(
                plugin = %name,
                error = %e,
                "rebuilt plugin could not rebind its virtual providers; keeping the trapped instance"
            );
            return false;
        }
        if let Some(previous) = self.get(name) {
            plugin.adopt_host_state_from(&previous).await;
        }
        warn!(plugin = %name, "recovering from wasm trap: publishing a fresh instance");
        self.swap(plugin);
        true
    }
}
