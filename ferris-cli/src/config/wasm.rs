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

use serde::{Deserialize, Serialize};

/// Guest-runtime diagnostics (`[wasm]`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WasmConfig {
    /// Collect wasm backtraces when a guest traps (`RuntimeConfig`
    /// `collect_backtraces`). Off by default: a backtrace costs time and memory
    /// on every trap, and a production install should not pay it unless an
    /// operator is actively debugging an app.
    #[serde(default)]
    pub backtraces: bool,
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
    pub fn policy_summary(&self) -> &'static str {
        "unbounded (no CPU/memory quotas; the process is the failure unit)"
    }
}
