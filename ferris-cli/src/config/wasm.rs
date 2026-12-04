//! `[wasm]` section: the operator's epoch budgets and diagnostics for guest
//! exports.
//!
//! The values are milliseconds because that is what an operator reasons about;
//! `ferris-wasm` converts them to engine ticks once per runtime. Every budget
//! has a ceiling: asking for more than the deployment allows is a boot error,
//! never a silent clamp. `backtraces` is the one non-budget switch: it turns on
//! trap backtraces for a debugging session. Keeping the section here (not in
//! `[server]`) mirrors where the runtime is built: the CLI owns the
//! `SharedRuntime` for `serve`, `run` and `dev`, and the server receives the
//! store.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Operator budgets and pool sizes for the plugin host (`[wasm]`).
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
    /// Live instances the host keeps for every app (`1` is the historical
    /// single-instance behaviour). See `ferris_wasm::RuntimeConfig`.
    ///
    /// An app whose `hooks.json` declares `doc_events` or `patch` needs **two**
    /// at minimum: the hook runs a published method from inside a document
    /// write, and one instance would make that nested call wait on the store its
    /// own outer frame holds. The boot raises such an app's floor to `2`
    /// automatically (a larger `app_instances` override wins). With a single
    /// instance the hook fails with a retryable `plugin-busy`/`503` instead of
    /// hanging the request.
    #[serde(default = "default_instances_per_app")]
    pub instances_per_app: usize,
    /// Operator ceiling for `instances_per_app` and every per-app override.
    #[serde(default = "default_max_instances_per_app")]
    pub max_instances_per_app: usize,
    /// Per-app pool-size overrides, keyed by app name.
    ///
    /// A load of that app uses this instead of `instances_per_app`. The site
    /// path fills it from `site_config.json`'s `plugins.<app>.instances`, so a
    /// deployment can size one hot app without resizing every app.
    #[serde(default)]
    pub app_instances: BTreeMap<String, usize>,
    /// Collect wasm backtraces when a guest traps (`RuntimeConfig`
    /// `collect_backtraces`). Off by default: a backtrace costs time and memory
    /// on every trap, and a production install should not pay it unless an
    /// operator is actively debugging an app.
    #[serde(default)]
    pub backtraces: bool,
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
            instances_per_app: default_instances_per_app(),
            max_instances_per_app: default_max_instances_per_app(),
            app_instances: BTreeMap::new(),
            backtraces: false,
        }
    }
}

impl WasmConfig {
    /// The pool sizes as one line for `ferris info`/`ferris doctor`:
    /// `default=<n>/<cap>`, followed by every per-app override.
    #[must_use]
    pub fn pool_summary(&self) -> String {
        use std::fmt::Write as _;
        let mut summary = format!(
            "default={}/{}",
            self.instances_per_app, self.max_instances_per_app
        );
        for (app, instances) in &self.app_instances {
            let _ = write!(summary, ", {app}={instances}");
        }
        summary
    }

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
        config.instances_per_app = self.instances_per_app;
        config.max_instances_per_app = self.max_instances_per_app;
        // Trap diagnostics are the operator's choice: `SharedRuntime::new`
        // turns this into `wasm_backtrace_max_frames(32)` or disables the
        // backtrace details entirely.
        config.collect_backtraces = self.backtraces;
        config.validate().map_err(|error| error.to_string())?;
        for (app, instances) in &self.app_instances {
            config
                .validate_instances_per_app(*instances)
                .map_err(|error| format!("[wasm.app_instances] {app}: {error}"))?;
        }
        Ok(())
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
        if self.max_instances_per_app == 0 {
            return Err("[wasm] max_instances_per_app must be greater than zero".to_string());
        }
        if self.instances_per_app == 0 {
            return Err("[wasm] instances_per_app must be at least 1".to_string());
        }
        if self.instances_per_app > self.max_instances_per_app {
            return Err(format!(
                "[wasm] instances_per_app = {} exceeds max_instances_per_app = {}",
                self.instances_per_app, self.max_instances_per_app
            ));
        }
        for (app, instances) in &self.app_instances {
            if *instances == 0 {
                return Err(format!("[wasm.app_instances] {app} must be at least 1"));
            }
            if *instances > self.max_instances_per_app {
                return Err(format!(
                    "[wasm.app_instances] {app} = {instances} exceeds \
                     max_instances_per_app = {}",
                    self.max_instances_per_app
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
pub(super) const fn default_instances_per_app() -> usize {
    1
}
pub(super) const fn default_max_instances_per_app() -> usize {
    32
}
