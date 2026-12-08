//! `[wasm]` section: the guest runtime's **diagnostics**, not resource quotas.
//!
//! The runtime is unbounded by default: no per-call epoch budget, no linear
//! memory ceiling, no response cap. The process is the unit of failure and the
//! OS supervisor (systemd/k8s/cgroup) owns the real ceiling. That removes the
//! budget/ceiling/instance matrix this module used to expose and the learning
//! curve that came with it.
//!
//! The remaining keys are `backtraces` (a debugging switch for traps, which
//! changes diagnostics only) and `[wasm.apps]` (optional supervisor overrides
//! for the apps the host detects as handlers).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// One app's process supervisor policy.
///
/// The host decides automatically whether an app needs its own process: an app
/// that declares routes, methods, assets, widgets, websites, an inbound TLS
/// listener, document hooks or virtual `DocType`s runs in `ferris-appd`; an app
/// that only declares metadata/fixtures is projected and released. These are
/// optional overrides for the apps that do get a process (nice, liveness,
/// cgroup), plus the component path.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppRuntimeConfig {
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
    /// Per-app supervisor overrides, keyed by app name. The host still decides
    /// which apps need a process; this table tunes those that do.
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
}
