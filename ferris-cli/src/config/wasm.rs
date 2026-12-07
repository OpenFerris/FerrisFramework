//! `[wasm]` section: the guest runtime's **diagnostics**, not resource quotas.
//!
//! The runtime is unbounded by default: no per-call epoch budget, no linear
//! memory ceiling, no response cap. The process is the unit of failure and the
//! OS supervisor (systemd/k8s/cgroup) owns the real ceiling. That removes the
//! budget/ceiling/instance matrix this module used to expose and the learning
//! curve that came with it.
//!
//! The only remaining key is `backtraces`, a debugging switch for traps. It
//! changes diagnostics, not semantics.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// One app's process-isolation policy.
///
/// `isolation = "process"` moves the app to its own OS process; the other
/// fields only matter then. The resource policy is still unbounded; these are
/// supervisor controls (nice, liveness, cgroup, sandbox).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppRuntimeConfig {
    /// `in-process` (default) or `process`.
    #[serde(default)]
    pub isolation: String,
    /// Component path relative to the plugins directory; absent means discover
    /// `<app>.wasm` / `<app>/<app>.wasm`.
    #[serde(default)]
    pub component: Option<String>,
    /// `nice` level for the app process; absent uses `DEFAULT_APP_NICE`.
    #[serde(default)]
    pub nice: Option<i32>,
    /// Liveness deadline for one call, in milliseconds; absent disables it.
    #[serde(default)]
    pub call_timeout_ms: Option<u64>,
    /// cgroup v2 root (e.g. `/sys/fs/cgroup/ferris`); absent disables cgroups.
    #[serde(default)]
    pub cgroup_root: Option<String>,
    /// Wrap the worker in bubblewrap (requires `bwrap`).
    #[serde(default)]
    pub sandbox: bool,
}

impl AppRuntimeConfig {
    /// Whether this app runs in its own process.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)]
    pub fn is_process(&self) -> bool {
        self.isolation.eq_ignore_ascii_case("process")
    }
}

/// Guest-runtime diagnostics (`[wasm]`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WasmConfig {
    /// Collect wasm backtraces when a guest traps (`RuntimeConfig`
    /// `collect_backtraces`). Off by default: a backtrace costs time and memory
    /// on every trap, and a production install should not pay it unless an
    /// operator is actively debugging an app.
    #[serde(default)]
    pub backtraces: bool,
    /// Per-app process-isolation policy, keyed by app name.
    #[serde(default)]
    pub apps: BTreeMap<String, AppRuntimeConfig>,
}

impl WasmConfig {
    /// Apply these diagnostics to a [`ferris_wasm::RuntimeConfig`].
    ///
    /// Resource policy is not configurable: [`ferris_wasm::RuntimeConfig::default`]
    /// is already unbounded and this method never touches a budget, a memory
    /// cap or the pool.
    #[cfg(feature = "wasm")]
    pub fn apply_to(&self, config: &mut ferris_wasm::RuntimeConfig) {
        config.collect_backtraces = self.backtraces;
    }

    /// A one-line summary for `ferris info`/`ferris doctor`.
    #[must_use]
    pub const fn policy_summary(&self) -> &'static str {
        "unbounded (no CPU/memory quotas; the process is the failure unit)"
    }

    /// The apps configured to run in their own process.
    #[allow(clippy::missing_const_for_fn)]
    #[must_use]
    pub fn process_apps(&self) -> impl Iterator<Item = (&str, &AppRuntimeConfig)> {
        self.apps
            .iter()
            .filter(|(_, config)| config.is_process())
            .map(|(name, config)| (name.as_str(), config))
    }
}
