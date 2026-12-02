//! `[wasm]` section: the operator's epoch budgets for guest exports.
//!
//! The values are milliseconds because that is what an operator reasons about;
//! `ferris-wasm` converts them to engine ticks once per runtime. Every budget
//! has a ceiling: asking for more than the deployment allows is a boot error,
//! never a silent clamp. Keeping the section here (not in `[server]`) mirrors
//! where the runtime is built: the CLI owns the `SharedRuntime` for `serve`,
//! `run` and `dev`, and the server receives the store.

use serde::{Deserialize, Serialize};

/// Operator budgets for the plugin host (`[wasm]`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WasmConfig {
    /// Epoch budget for one inbound HTTP request (`handle-request` and the
    /// request-shaped exports that ride on it). Default 10 s.
    #[serde(default = "default_http_call_budget_ms")]
    pub http_call_budget_ms: u64,
    /// Epoch budget for one `handle-job`. The job row's own `timeout` narrows
    /// it; the ceiling always wins. Default 60 s.
    #[serde(default = "default_job_call_budget_ms")]
    pub job_call_budget_ms: u64,
    /// Epoch budget for `describe()`. Default 30 s.
    #[serde(default = "default_describe_budget_ms")]
    pub describe_budget_ms: u64,
    /// Epoch budget for lifecycle hooks (`app-install`, `app-migrate`,
    /// `app-uninstall`) and document events. Default 60 s.
    #[serde(default = "default_lifecycle_budget_ms")]
    pub lifecycle_budget_ms: u64,
    /// Operator ceiling for `http_call_budget_ms`.
    #[serde(default = "default_max_http_call_budget_ms")]
    pub max_http_call_budget_ms: u64,
    /// Operator ceiling for `job_call_budget_ms`.
    #[serde(default = "default_max_job_call_budget_ms")]
    pub max_job_call_budget_ms: u64,
    /// Operator ceiling for `describe_budget_ms`.
    #[serde(default = "default_max_describe_budget_ms")]
    pub max_describe_budget_ms: u64,
    /// Operator ceiling for `lifecycle_budget_ms`.
    #[serde(default = "default_max_lifecycle_budget_ms")]
    pub max_lifecycle_budget_ms: u64,
}

impl Default for WasmConfig {
    fn default() -> Self {
        Self {
            http_call_budget_ms: default_http_call_budget_ms(),
            job_call_budget_ms: default_job_call_budget_ms(),
            describe_budget_ms: default_describe_budget_ms(),
            lifecycle_budget_ms: default_lifecycle_budget_ms(),
            max_http_call_budget_ms: default_max_http_call_budget_ms(),
            max_job_call_budget_ms: default_max_job_call_budget_ms(),
            max_describe_budget_ms: default_max_describe_budget_ms(),
            max_lifecycle_budget_ms: default_max_lifecycle_budget_ms(),
        }
    }
}

impl WasmConfig {
    /// Apply these budgets to a [`ferris_wasm::RuntimeConfig`].
    ///
    /// The caller still goes through `SharedRuntime::new`, which runs the same
    /// validation again: the config layer must not be the only gate.
    ///
    /// # Errors
    ///
    /// A budget above its ceiling returns a message naming both fields.
    /// `ferris serve`/`run`/`dev` propagate it as a boot failure.
    #[cfg(feature = "wasm")]
    pub fn apply_to(&self, config: &mut ferris_wasm::RuntimeConfig) -> Result<(), String> {
        self.validate()?;
        config.http_call_budget_ms = self.http_call_budget_ms;
        config.job_call_budget_ms = self.job_call_budget_ms;
        config.describe_budget_ms = self.describe_budget_ms;
        config.lifecycle_budget_ms = self.lifecycle_budget_ms;
        config.max_http_call_budget_ms = self.max_http_call_budget_ms;
        config.max_job_call_budget_ms = self.max_job_call_budget_ms;
        config.max_describe_budget_ms = self.max_describe_budget_ms;
        config.max_lifecycle_budget_ms = self.max_lifecycle_budget_ms;
        config.validate().map_err(|error| error.to_string())
    }

    /// Validate the budgets against their ceilings without building a runtime.
    ///
    /// `ferris doctor` uses this so a bad `[wasm]` table is reported as a
    /// critical check instead of only surfacing on the next `serve`. The same
    /// rule runs again in `SharedRuntime::new`; this is the early, readable
    /// copy.
    ///
    /// # Errors
    ///
    /// A budget above its ceiling, naming both fields.
    pub fn validate(&self) -> Result<(), String> {
        let caps = [
            (
                "http_call_budget_ms",
                self.http_call_budget_ms,
                "max_http_call_budget_ms",
                self.max_http_call_budget_ms,
            ),
            (
                "job_call_budget_ms",
                self.job_call_budget_ms,
                "max_job_call_budget_ms",
                self.max_job_call_budget_ms,
            ),
            (
                "describe_budget_ms",
                self.describe_budget_ms,
                "max_describe_budget_ms",
                self.max_describe_budget_ms,
            ),
            (
                "lifecycle_budget_ms",
                self.lifecycle_budget_ms,
                "max_lifecycle_budget_ms",
                self.max_lifecycle_budget_ms,
            ),
        ];
        for (field, value, cap_field, cap) in caps {
            if value > cap {
                return Err(format!(
                    "[wasm] {field} = {value} ms exceeds {cap_field} = {cap} ms"
                ));
            }
        }
        Ok(())
    }

    /// The budgets as `(name, value, ceiling)` rows, for `ferris doctor` and
    /// `ferris info`.
    #[must_use]
    pub const fn budgets(&self) -> [(&'static str, u64, u64); 4] {
        [
            (
                "http_call_budget_ms",
                self.http_call_budget_ms,
                self.max_http_call_budget_ms,
            ),
            (
                "job_call_budget_ms",
                self.job_call_budget_ms,
                self.max_job_call_budget_ms,
            ),
            (
                "describe_budget_ms",
                self.describe_budget_ms,
                self.max_describe_budget_ms,
            ),
            (
                "lifecycle_budget_ms",
                self.lifecycle_budget_ms,
                self.max_lifecycle_budget_ms,
            ),
        ]
    }
}

pub(super) const fn default_http_call_budget_ms() -> u64 {
    10_000
}
pub(super) const fn default_job_call_budget_ms() -> u64 {
    60_000
}
pub(super) const fn default_describe_budget_ms() -> u64 {
    30_000
}
pub(super) const fn default_lifecycle_budget_ms() -> u64 {
    60_000
}
pub(super) const fn default_max_http_call_budget_ms() -> u64 {
    120_000
}
pub(super) const fn default_max_job_call_budget_ms() -> u64 {
    900_000
}
pub(super) const fn default_max_describe_budget_ms() -> u64 {
    300_000
}
pub(super) const fn default_max_lifecycle_budget_ms() -> u64 {
    900_000
}
