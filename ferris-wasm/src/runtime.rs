use std::ffi::OsString;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use tracing::warn;

use crate::error::{Result as FResult, WasmError};

/// Environment variable that pins the wasmtime compile-cache directory.
///
/// Read here, not by each caller, so a deployment can move the cache without a
/// code path knowing about it. An explicit [`RuntimeConfig::compile_cache_dir`]
/// wins over it.
pub const CACHE_DIR_ENV: &str = "FERRIS_WASM_CACHE_DIR";

/// Tunables applied to the shared runtime's engines.
///
/// **The default policy is unbounded.** A guest owns the machine's resources:
/// no linear-memory ceiling, no response cap, no epoch budget per call. The
/// process is the unit of failure (`fail_fast`): a trap or a watchdog abort
/// takes the whole server down and the external supervisor (systemd, k8s)
/// restarts it. The remaining knobs are the compiler/cache settings and the
/// security surface, not resource quotas.
///
/// The per-call budgets and the `max_*` memory fields are kept for the
/// **internal sandbox profile** (tests and embedders that opt into it) but are
/// not reachable from `ferris.toml`: the CLI builds [`Self::default`] and never
/// overrides them. `sandboxed == true` is the only way to re-enable them, and
/// no product config sets it.
#[derive(Debug, Clone)]
#[allow(clippy::struct_excessive_bools)] // one field per independent engine tunable
pub struct RuntimeConfig {
    /// Fail-fast policy: a trap or a watchdog expiration aborts the
    /// process instead of rebuilding one instance and serving a degraded app.
    ///
    /// This is the "all or nothing" contract: the process is the unit of
    /// failure. Tests set it to `false` so they can exercise the recovery path
    /// without killing the test runner.
    pub fail_fast: bool,
    /// Internal sandbox profile switch. `false` (the default) means unbounded:
    /// [`Self::max_memory_bytes`], the epoch budgets and [`Self::max_response_bytes`]
    /// are ignored. `true` restores the historical per-call caps for tests and
    /// embedders that want a quota.
    pub sandboxed: bool,
    /// Ceiling for a single plugin instance's linear memory. Ignored when
    /// [`Self::sandboxed`] is false (the default).
    pub max_memory_bytes: usize,
    /// Ceiling for one response body drained out of a guest's `stream<u8>`, in
    /// bytes.
    ///
    /// The host buffers the guest's reply at the boundary (see
    /// [`crate::plugin::drain_response`]), so an unbounded stream would let a
    /// guest grow host memory until the process dies. The default is 8 MiB,
    /// deliberately below [`Self::max_memory_bytes`] (64 MiB): a reply larger
    /// than that is a plugin fault or an abusive artifact, not a normal
    /// document payload. A body over the cap is refused with a typed error and
    /// a truncated `200` is never returned.
    pub max_response_bytes: usize,
    /// Wall-clock ceiling for draining one guest response stream, in
    /// milliseconds.
    ///
    /// wasmtime does not advance the epoch while a guest is suspended on a
    /// stream, so the per-call epoch budget cannot interrupt a writer that
    /// never completes. This wall-clock timeout is the only bound on the
    /// drain; on expiry the call fails as a timeout and the poisoned instance
    /// is replaced by the pool.
    pub response_stream_timeout_ms: u64,
    /// Maximum native stack a plugin may consume; keeps traps from taking down
    /// the host.
    pub max_wasm_stack_bytes: usize,
    /// Enable epoch interruption: a plugin that runs too long between host
    /// checkpoints is trapped instead of hanging the process.
    pub enable_epoch_interrupts: bool,
    /// How often the background clock bumps the shared engine's epoch.
    pub epoch_increment_ms: u64,
    /// Whether wasm backtraces are collected on traps. Off is safer and faster.
    pub collect_backtraces: bool,
    /// Compiler optimization target for the shared engine.
    pub opt_level: wasmtime::OptLevel,
    /// Canonicalize NaNs. Breaks leakage of host NaN bit patterns.
    pub nan_canonicalization: bool,
    /// Keep compiled artifacts in wasmtime's on-disk cache.
    ///
    /// Off by default: a library should not write to disk behind the caller's
    /// back. `ferris dev` turns it on, because there the same component is
    /// loaded over and over and recompiling it from cranelift every time was
    /// the bulk of a hot reload (~800 ms for a 3.5 MiB app).
    pub compile_cache: bool,
    /// Directory for the compile cache; `None` means wasmtime's default.
    ///
    /// [`CACHE_DIR_ENV`] overrides the default too, but this field wins over
    /// the variable. The directory is created when missing; if it cannot be
    /// created, written to, or opened as a cache, the engine is built **without**
    /// a cache and a warning is logged — a read-only home must not stop a boot.
    pub compile_cache_dir: Option<PathBuf>,
    /// Enable the WebAssembly threads proposal (atomics and shared memories).
    ///
    /// **Off by default.** Threads are opt-in per deployment: they do not extend
    /// the host-facing surface (a `threads` app has no extra import), but a
    /// shared memory bypasses [`wasmtime::StoreLimits`] on growth and
    /// `atomic.wait` without a timeout can park an OS worker. Enabling this only
    /// builds the *threaded* engine; each component still has to be selected by
    /// [`crate::sandbox::scan_component`] (shared memory or atomics), declare
    /// the `threads` capability in its descriptor, and be approved by the
    /// operator's `grants.toml`. Ordinary components always run on the base
    /// engine, which rejects a shared memory at validation.
    ///
    /// This also sets `Config::shared_memory` on the threaded engine: wasmtime
    /// keeps it off by default even when the proposal compiles, so without it a
    /// guest with a shared memory would compile and then fail to instantiate.
    pub wasm_threads: bool,
    /// Total declared shared-memory maximum one component may request, in
    /// bytes, over every shared memory it defines (all instantiations).
    ///
    /// [`wasmtime::StoreLimits`] never observes a shared memory's *growth*, so
    /// the declared maximum is the only hard ceiling the engine enforces. The
    /// load path compares the scan's `shared_max_bytes` against this value
    /// before compilation and rejects the artifact when it is larger. `0`
    /// rejects every shared-memory component even when [`Self::wasm_threads`]
    /// is on.
    pub max_shared_memory_bytes: usize,
    /// Epoch budget for one inbound HTTP request, in milliseconds.
    ///
    /// Covers `handle-request` and the request-shaped exports that ride on it
    /// (stream frames, datagrams, UI assets and virtual providers). Ten seconds
    /// is the historical per-call budget and still interrupts a runaway loop
    /// while leaving room for a cold docstore query.
    pub http_call_budget_ms: u64,
    /// Epoch budget for one `handle-job`, in milliseconds.
    ///
    /// The job row's own `timeout` narrows this value, never widens it. The
    /// default is deliberately larger than [`Self::http_call_budget_ms`]: a
    /// queued job is expected to do work a request cannot.
    pub job_call_budget_ms: u64,
    /// Epoch budget for one `describe()`, in milliseconds.
    ///
    /// An app with hundreds of DocTypes declares them in one call; this budget
    /// is separate from the request budget so publishing a large app does not
    /// depend on request latency.
    pub describe_budget_ms: u64,
    /// Epoch budget for a lifecycle hook (`app-install`, `app-migrate`,
    /// `app-uninstall`) and document-event handlers, in milliseconds.
    pub lifecycle_budget_ms: u64,
    /// Operator ceiling for [`Self::http_call_budget_ms`].
    ///
    /// A configured budget above its ceiling is a boot error, never a silent
    /// clamp: the operator asked for something the deployment refuses.
    pub max_http_call_budget_ms: u64,
    /// Operator ceiling for [`Self::job_call_budget_ms`].
    pub max_job_call_budget_ms: u64,
    /// Operator ceiling for [`Self::describe_budget_ms`].
    pub max_describe_budget_ms: u64,
    /// Operator ceiling for [`Self::lifecycle_budget_ms`].
    pub max_lifecycle_budget_ms: u64,
    /// Rows claimed per app on one pass of the durable `doctype_event` outbox.
    ///
    /// The drainer visits every app that has a due row, so a quiet app is never
    /// starved by a noisy one: its own batch is delivered before the noisy
    /// app's backlog continues. This is the per-app delivery quota; the outbox
    /// itself keeps accepting rows (a confirmed write must not lose its event).
    pub event_outbox_batch_per_app: usize,
    /// Maximum rows of one app claimed (`delivering`) at the same time.
    ///
    /// A second, per-app ceiling on in-flight deliveries. It bounds how much of
    /// the outbox one app can occupy while its guest is slow; it never rejects
    /// an enqueue. `0` means "use [`Self::event_outbox_batch_per_app`]".
    pub event_outbox_inflight_per_app: usize,
    /// Delivery attempts before a row is moved to `dead`.
    pub event_outbox_max_attempts: u32,
    /// Base delay of the exponential retry, in milliseconds.
    pub event_outbox_retry_base_ms: u64,
    /// Ceiling of the exponential retry, in milliseconds.
    pub event_outbox_retry_max_ms: u64,
    /// A soft per-app backlog that produces one throttled warning (the rows
    /// stay pending and are delivered). Metrics carry the exact counts.
    pub event_outbox_pending_warn_per_app: usize,
    /// Live instances the host keeps per app.
    ///
    /// One instance serializes every call that lands on it; N instances let up
    /// to N calls of the same app run in parallel on the shared engine. The
    /// default is **one**, which reproduces the historical single-instance
    /// behaviour. The value is a global default: a site may override it per app
    /// (`[wasm.app_instances] <app> = N`, or `plugins.<app>.instances` in
    /// `site_config.json`).
    ///
    /// # Memory
    ///
    /// Each instance is an independent store with its own linear memory, so the
    /// deployment pays roughly N × `max_memory_bytes` in the worst case.
    pub instances_per_app: usize,
    /// Operator ceiling for [`Self::instances_per_app`] and every per-app
    /// override.
    ///
    /// A configured value above this is a boot error, never a silent clamp:
    /// the operator asked for a pool the deployment refuses. `0` is invalid.
    pub max_instances_per_app: usize,
}

/// The bounded drain policy for a guest response stream.
///
/// [`RuntimeConfig::stream_limits`] derives it once per instance, so the
/// boundary ([`crate::plugin::drain_response`]) receives the same cap and
/// timeout as the configuration that produced the runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamLimits {
    /// Maximum bytes accepted from one response stream.
    pub max_bytes: usize,
    /// Maximum wall-clock time spent draining one response stream.
    pub timeout_ms: u64,
}

impl StreamLimits {
    /// Default cap: 8 MiB, below the default 64 MiB guest linear memory.
    pub const DEFAULT_MAX_BYTES: usize = 8 * 1024 * 1024;
    /// Default drain deadline: 30 seconds.
    pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;

    /// Resolve the limits from the operator's runtime configuration.
    #[must_use]
    pub const fn new(max_bytes: usize, timeout_ms: u64) -> Self {
        Self {
            max_bytes,
            timeout_ms,
        }
    }

    /// The drain deadline as a [`Duration`].
    #[must_use]
    pub const fn timeout(&self) -> Duration {
        Duration::from_millis(self.timeout_ms)
    }
}

impl Default for StreamLimits {
    fn default() -> Self {
        Self::new(Self::DEFAULT_MAX_BYTES, Self::DEFAULT_TIMEOUT_MS)
    }
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            // Unbounded policy: the host does not quota the guest. The OS
            // (cgroup) and the external supervisor own the real ceiling.
            fail_fast: true,
            sandboxed: false,
            max_memory_bytes: usize::MAX,
            max_response_bytes: usize::MAX,
            response_stream_timeout_ms: u64::MAX,
            // 0 = let wasmtime use its own default stack; do not impose one.
            max_wasm_stack_bytes: 0,
            // No epoch per call: a guest is not preempted by a budget. A hang
            // is handled by the external supervisor (systemd/k8s) or by an
            // optional watchdog in the deployment.
            enable_epoch_interrupts: false,
            epoch_increment_ms: 10,
            collect_backtraces: false,
            opt_level: wasmtime::OptLevel::SpeedAndSize,
            nan_canonicalization: false,
            compile_cache: false,
            compile_cache_dir: None,
            wasm_threads: false,
            max_shared_memory_bytes: usize::MAX,
            // The per-call limits exist only for the internal sandbox profile.
            http_call_budget_ms: u64::MAX,
            job_call_budget_ms: u64::MAX,
            describe_budget_ms: u64::MAX,
            lifecycle_budget_ms: u64::MAX,
            max_http_call_budget_ms: u64::MAX,
            max_job_call_budget_ms: u64::MAX,
            max_describe_budget_ms: u64::MAX,
            max_lifecycle_budget_ms: u64::MAX,
            event_outbox_batch_per_app: 16,
            event_outbox_inflight_per_app: 64,
            event_outbox_max_attempts: 6,
            event_outbox_retry_base_ms: 250,
            event_outbox_retry_max_ms: 300_000,
            event_outbox_pending_warn_per_app: 10_000,
            instances_per_app: 1,
            max_instances_per_app: 32,
        }
    }
}

impl RuntimeConfig {
    /// Check the operator's budgets before any engine is built.
    ///
    /// Runs at boot, in [`SharedRuntime::new`], so a configuration that asks a
    /// guest for more than the operator's ceiling fails with a clear error
    /// instead of silently running with a different value. `epoch_increment_ms`
    /// is validated here too: every budget is converted to ticks by dividing by
    /// it.
    ///
    /// # Errors
    ///
    /// [`WasmError::InvalidConfig`] naming the offending field pair.
    pub fn validate(&self) -> FResult<()> {
        if self.epoch_increment_ms == 0 {
            return Err(WasmError::InvalidConfig {
                message: "epoch_increment_ms must be greater than zero".to_string(),
            });
        }
        if self.max_response_bytes == 0 {
            return Err(WasmError::InvalidConfig {
                message: "max_response_bytes must be greater than zero".to_string(),
            });
        }
        if self.response_stream_timeout_ms == 0 {
            return Err(WasmError::InvalidConfig {
                message: "response_stream_timeout_ms must be greater than zero".to_string(),
            });
        }
        for kind in [
            crate::budget::CallKind::Http,
            crate::budget::CallKind::Job,
            crate::budget::CallKind::Describe,
            crate::budget::CallKind::Lifecycle,
        ] {
            let requested = self.call_budget_ms(kind);
            let cap = self.call_budget_cap_ms(kind);
            if requested > cap {
                return Err(WasmError::InvalidConfig {
                    message: format!(
                        "{} = {requested} ms exceeds its operator ceiling {} = {cap} ms",
                        kind.budget_field(),
                        kind.cap_field(),
                    ),
                });
            }
        }
        if self.event_outbox_batch_per_app == 0 {
            return Err(WasmError::InvalidConfig {
                message: "event_outbox_batch_per_app must be greater than zero".to_string(),
            });
        }
        if self.event_outbox_retry_base_ms == 0 {
            return Err(WasmError::InvalidConfig {
                message: "event_outbox_retry_base_ms must be greater than zero".to_string(),
            });
        }
        if self.max_instances_per_app == 0 {
            return Err(WasmError::InvalidConfig {
                message: "max_instances_per_app must be greater than zero".to_string(),
            });
        }
        self.validate_instances_per_app(self.instances_per_app)?;
        Ok(())
    }

    /// Check one pool size against the operator ceiling.
    ///
    /// The store runs this again per app, so a per-app override cannot bypass
    /// the runtime's own validation.
    ///
    /// # Errors
    ///
    /// [`WasmError::InvalidConfig`] when `instances` is zero or above
    /// [`Self::max_instances_per_app`].
    pub fn validate_instances_per_app(&self, instances: usize) -> FResult<()> {
        if instances == 0 {
            return Err(WasmError::InvalidConfig {
                message: "instances_per_app must be at least 1".to_string(),
            });
        }
        if instances > self.max_instances_per_app {
            return Err(WasmError::InvalidConfig {
                message: format!(
                    "instances_per_app = {instances} exceeds max_instances_per_app = {}",
                    self.max_instances_per_app
                ),
            });
        }
        Ok(())
    }

    /// The configured budget of `kind`, in milliseconds.
    #[must_use]
    pub const fn call_budget_ms(&self, kind: crate::budget::CallKind) -> u64 {
        match kind {
            crate::budget::CallKind::Http => self.http_call_budget_ms,
            crate::budget::CallKind::Job => self.job_call_budget_ms,
            crate::budget::CallKind::Describe => self.describe_budget_ms,
            crate::budget::CallKind::Lifecycle => self.lifecycle_budget_ms,
        }
    }

    /// The operator ceiling of `kind`, in milliseconds.
    #[must_use]
    pub const fn call_budget_cap_ms(&self, kind: crate::budget::CallKind) -> u64 {
        match kind {
            crate::budget::CallKind::Http => self.max_http_call_budget_ms,
            crate::budget::CallKind::Job => self.max_job_call_budget_ms,
            crate::budget::CallKind::Describe => self.max_describe_budget_ms,
            crate::budget::CallKind::Lifecycle => self.max_lifecycle_budget_ms,
        }
    }

    /// This config's budgets resolved to epoch ticks.
    #[must_use]
    pub const fn call_budgets(&self) -> crate::budget::CallBudgets {
        crate::budget::CallBudgets::from_config(self)
    }

    /// This config's response-drain policy.
    #[must_use]
    pub const fn stream_limits(&self) -> StreamLimits {
        StreamLimits::new(self.max_response_bytes, self.response_stream_timeout_ms)
    }

    /// Apply the settings both engines share.
    ///
    /// No setting is fatal here: an unusable compile-cache directory downgrades
    /// to "no cache" with a warning, so a read-only home cannot stop a boot.
    /// `Engine::new` is still the place a config the engine rejects surfaces.
    fn apply_common(&self, config: &mut wasmtime::Config, cache: Option<&wasmtime::Cache>) {
        // `0` means "do not impose a stack cap": leave wasmtime's own default.
        if self.max_wasm_stack_bytes > 0 {
            config.max_wasm_stack(self.max_wasm_stack_bytes);
        }
        config
            .cranelift_opt_level(self.opt_level)
            .cranelift_nan_canonicalization(self.nan_canonicalization);

        if self.enable_epoch_interrupts {
            config.epoch_interruption(true);
        }

        if self.collect_backtraces {
            config.wasm_backtrace_max_frames(NonZeroUsize::new(32));
        } else {
            config.wasm_backtrace_details(wasmtime::WasmBacktraceDetails::Disable);
        }

        if let Some(cache) = cache {
            config.cache(Some(cache.clone()));
        }
    }

    /// Build one engine: the base engine, or the threaded engine.
    ///
    /// The threaded engine sets **both** proposal switches. `wasm_threads` only
    /// lets the proposal *compile*; creating a shared memory is a separate knob
    /// (`Config::shared_memory`) that is off by default.
    fn build_engine(
        &self,
        threads: bool,
        cache: Option<&wasmtime::Cache>,
    ) -> wasmtime::Result<wasmtime::Engine> {
        let mut config = wasmtime::Config::new();
        self.apply_common(&mut config, cache);
        config.wasm_threads(threads);
        config.shared_memory(threads);
        wasmtime::Engine::new(&config)
    }

    /// The resolved cache directory, before any filesystem work.
    fn cache_directory(&self) -> Option<PathBuf> {
        resolve_cache_directory(
            self.compile_cache_dir.as_deref(),
            std::env::var_os(CACHE_DIR_ENV),
        )
    }

    /// Build the wasmtime cache, or `None` when the directory is unusable.
    ///
    /// A cache is an optimisation: an unwritable home, a path that is a file,
    /// or a relative path that cannot be made absolute downgrades to compiling
    /// every artifact instead of failing the boot with a compile-cache error.
    fn cache(&self) -> Option<wasmtime::Cache> {
        let directory = match self.cache_directory() {
            Some(directory) => match std::path::absolute(&directory) {
                Ok(directory) => Some(directory),
                Err(error) => {
                    warn!(
                        directory = %directory.display(),
                        %error,
                        "wasmtime compile cache path cannot be resolved; continuing without a cache"
                    );
                    return None;
                }
            },
            None => None,
        };

        if let Some(directory) = &directory
            && let Err(error) = prepare_cache_directory(directory)
        {
            warn!(
                directory = %directory.display(),
                %error,
                "wasmtime compile cache directory is not usable; continuing without a cache"
            );
            return None;
        }

        let mut cache_config = wasmtime::CacheConfig::new();
        if let Some(directory) = directory {
            cache_config.with_directory(directory);
        }
        match wasmtime::Cache::new(cache_config) {
            Ok(cache) => Some(cache),
            Err(error) => {
                warn!(
                    %error,
                    "wasmtime compile cache could not be initialised; continuing without a cache"
                );
                None
            }
        }
    }
}

/// Pick the compile-cache directory: an explicit one wins over the environment,
/// and an empty variable means "unset".
fn resolve_cache_directory(explicit: Option<&Path>, from_env: Option<OsString>) -> Option<PathBuf> {
    if let Some(explicit) = explicit {
        return Some(explicit.to_path_buf());
    }
    match from_env {
        Some(value) if !value.is_empty() => Some(PathBuf::from(value)),
        _ => None,
    }
}

/// Create `directory` and prove it accepts a file.
///
/// `wasmtime::Cache::new` does not touch the directory until compilation, so a
/// read-only path would otherwise surface much later, on the first guest call.
fn prepare_cache_directory(directory: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    let probe = directory.join(format!(".ferris-cache-probe-{}", std::process::id()));
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&probe)?;
    // A leftover probe is harmless; the directory has already proven writable.
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

/// The shared runtime. Create **one** per process and hand clones of it to
/// the plugin store and any other runtime consumer.
///
/// It owns up to **two** engines:
///
/// * the **base** engine, with the threads proposal and shared memory off. Every
///   ordinary component compiles and instantiates here; a shared memory is
///   refused at validation, so this is a physical barrier independent of the
///   artifact scanner.
/// * the **threaded** engine, built only when [`RuntimeConfig::wasm_threads`]
///   is on. A component the scanner classifies as needing threads is compiled
///   and instantiated here.
///
/// Engines are not interchangeable: a `Component`, `Store` and `Linker` are all
/// engine-bound. Each engine therefore owns its own [`LinkerBank`], and
/// [`Self::engine_for`] is the one place a load picks between them.
pub struct SharedRuntime {
    /// Base engine: `wasm_threads(false)`, `shared_memory(false)`.
    engine: wasmtime::Engine,
    /// Present only when the operator enabled [`RuntimeConfig::wasm_threads`].
    threaded: Option<wasmtime::Engine>,
    config: RuntimeConfig,
    /// Claimed by the one epoch-clock task this runtime may have.
    clock: OnceLock<()>,
    /// Both linker shapes, registered once here and cloned by every plugin
    /// (see [`crate::linkers`]). Building a `Linker` per plugin re-ran the
    /// entire host registration for an artifact every plugin shares.
    linkers: crate::linkers::LinkerBank,
    /// The threaded engine's own bank. `None` exactly when [`Self::threaded`]
    /// is `None`: a `Linker` belongs to the engine it was built against.
    threaded_linkers: Option<crate::linkers::LinkerBank>,
}

impl std::fmt::Debug for SharedRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedRuntime")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl SharedRuntime {
    /// Build the shared engine and its linker bank from a [`RuntimeConfig`].
    ///
    /// # Errors
    ///
    /// Returns an error when the engine rejects the resulting configuration
    /// (for example, a stack cap larger than `async_stack_size`), or when the
    /// framework/WASI host surface cannot be registered on a linker.
    pub fn new(config: RuntimeConfig) -> crate::error::Result<Self> {
        // Budgets are the operator's contract with every guest: a request for
        // more than the ceiling stops the boot here, before an engine exists.
        config.validate()?;
        if !config.enable_epoch_interrupts {
            warn!(
                "epoch interrupts are disabled: guest calls have no CPU deadline and a runaway guest can hang the runtime"
            );
        }
        // One cache instance for both engines: `wasmtime::Cache` is `Clone`, and
        // the cache key hashes the engine's feature set, so the same bytes
        // compiled with and without threads never collide.
        let cache = if config.compile_cache {
            config.cache()
        } else {
            None
        };
        let engine = config.build_engine(false, cache.as_ref())?;
        let threaded = if config.wasm_threads {
            Some(config.build_engine(true, cache.as_ref())?)
        } else {
            None
        };
        let linkers = crate::linkers::LinkerBank::new(&engine)?;
        let threaded_linkers = match &threaded {
            Some(engine) => Some(crate::linkers::LinkerBank::new(engine)?),
            None => None,
        };
        Ok(Self {
            engine,
            threaded,
            config,
            clock: OnceLock::new(),
            linkers,
            threaded_linkers,
        })
    }

    /// The base engine: no threads proposal, no shared memory.
    ///
    /// Passed to every ordinary component instantiation. It is also the engine
    /// the epoch clock must keep ticking even when a threaded engine exists.
    #[must_use]
    pub const fn engine(&self) -> &wasmtime::Engine {
        &self.engine
    }

    /// The threaded engine, when the operator enabled
    /// [`RuntimeConfig::wasm_threads`].
    #[must_use]
    pub const fn threaded_engine(&self) -> Option<&wasmtime::Engine> {
        self.threaded.as_ref()
    }

    /// The engine a component with (`true`) or without (`false`) threads needs.
    ///
    /// A request for the threaded engine when threads are off is a typed error,
    /// never a silent downgrade to the base engine: the base engine would then
    /// fail somewhere deeper with an untyped validation error.
    ///
    /// # Errors
    ///
    /// [`WasmError::ThreadsEngineUnavailable`] when `threaded` is true and the
    /// runtime was built with [`RuntimeConfig::wasm_threads`] off.
    pub fn engine_for(&self, threaded: bool) -> FResult<&wasmtime::Engine> {
        if !threaded {
            return Ok(&self.engine);
        }
        self.threaded
            .as_ref()
            .ok_or(WasmError::ThreadsEngineUnavailable)
    }

    /// The linker shape an instance needs: the world-mounted variant when the
    /// app's world was mounted, the fail-closed variant otherwise, on the base
    /// engine.
    ///
    /// Both were registered when the runtime was built; each call clones one
    /// rather than rebuilding the host surface.
    pub(crate) fn linker(
        &self,
        mounted_world: bool,
    ) -> wasmtime::component::Linker<crate::host_impl::RealHostState> {
        self.linkers.for_world(mounted_world)
    }

    /// [`Self::linker`] for the engine [`Self::engine_for`] selected.
    ///
    /// # Errors
    ///
    /// [`WasmError::ThreadsEngineUnavailable`] when the threaded bank is asked
    /// for and threads are off.
    pub(crate) fn linker_for(
        &self,
        threaded: bool,
        mounted_world: bool,
    ) -> FResult<wasmtime::component::Linker<crate::host_impl::RealHostState>> {
        let bank = if threaded {
            self.threaded_linkers
                .as_ref()
                .ok_or(WasmError::ThreadsEngineUnavailable)?
        } else {
            &self.linkers
        };
        Ok(bank.for_world(mounted_world))
    }

    /// The active tunables.
    #[must_use]
    pub const fn config(&self) -> &RuntimeConfig {
        &self.config
    }

    /// Start the epoch clock once for this runtime, if interrupts are enabled.
    ///
    /// Returns `Some` only for the call that actually spawns the task. It
    /// returns `None` when:
    ///
    /// * epoch interrupts are off — there is no deadline to fire;
    /// * the call is outside a tokio runtime — the slot is **not** consumed, so
    ///   a later in-runtime call can still start the clock;
    /// * a clock was already started for this runtime — starting a second one
    ///   would double the tick rate and fire every call deadline sooner.
    ///
    /// The task increments the shared engine's epoch every
    /// `epoch_increment_ms`, so any plugin that exceeds a deadline is
    /// interrupted at the next checkpoint. The handle is detached (runs for the
    /// process lifetime) unless the caller keeps it.
    #[must_use]
    pub fn ensure_epoch_clock(&self) -> Option<tokio::task::JoinHandle<()>> {
        if !self.config.enable_epoch_interrupts {
            return None;
        }
        // Checked *before* claiming the slot: a call from a synchronous boot
        // path must not burn the runtime's one chance to start the clock.
        let handle = tokio::runtime::Handle::try_current().ok()?;
        if self.clock.set(()).is_err() {
            return None;
        }
        // Both engines share this one clock. A store's epoch is per engine, so
        // ticking only the base engine would leave every threaded plugin
        // without a deadline.
        let engines: Vec<wasmtime::Engine> = std::iter::once(self.engine.clone())
            .chain(self.threaded.clone())
            .collect();
        let period = Duration::from_millis(self.config.epoch_increment_ms);
        Some(handle.spawn(async move {
            let mut ticker = tokio::time::interval(period);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                for engine in &engines {
                    engine.increment_epoch();
                }
            }
        }))
    }

    /// Start the epoch clock if interrupts are enabled.
    ///
    /// Kept for callers written against the pre-idempotent API; it is exactly
    /// [`Self::ensure_epoch_clock`], so a second call returns `None`.
    #[must_use]
    pub fn spawn_epoch_clock(&self) -> Option<tokio::task::JoinHandle<()>> {
        self.ensure_epoch_clock()
    }
}

impl Default for SharedRuntime {
    fn default() -> Self {
        Self::new(RuntimeConfig::default()).expect("shared wasmtime engine failed to start")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn default_config_is_unbounded() {
        let config = RuntimeConfig::default();
        assert!(config.fail_fast, "the process is the unit of failure");
        assert!(!config.sandboxed, "resource quotas are opt-in only");
        assert!(!config.enable_epoch_interrupts, "no per-call CPU budget");
        assert_eq!(config.max_memory_bytes, usize::MAX);
        assert_eq!(config.max_response_bytes, usize::MAX);
        assert_eq!(config.max_wasm_stack_bytes, 0, "wasmtime's own default");
        assert_eq!(config.max_shared_memory_bytes, usize::MAX);
        assert_eq!(config.http_call_budget_ms, u64::MAX);
        assert_eq!(config.job_call_budget_ms, u64::MAX);
        assert_eq!(config.describe_budget_ms, u64::MAX);
        assert_eq!(config.lifecycle_budget_ms, u64::MAX);
        assert_eq!(config.instances_per_app, 1);
        assert_eq!(config.max_instances_per_app, 32);
        assert!(!config.collect_backtraces);
        assert!(config.epoch_increment_ms > 0);
        assert!(
            !config.wasm_threads,
            "threads are opt-in: a deployment must ask for the threaded engine"
        );
        assert!(
            config.validate().is_ok(),
            "unbounded defaults must pass validation"
        );
    }

    /// A pool larger than the operator ceiling is a boot error, never a silent
    /// clamp; zero instances is invalid too.
    #[test]
    fn the_pool_size_is_validated_against_its_ceiling() {
        let mut config = RuntimeConfig::default();
        assert!(config.validate_instances_per_app(1).is_ok());
        assert!(config.validate_instances_per_app(32).is_ok());
        assert!(config.validate_instances_per_app(0).is_err());
        assert!(config.validate_instances_per_app(33).is_err());

        config.instances_per_app = 33;
        assert!(config.validate().is_err(), "the default is validated too");
        config.instances_per_app = 2;
        config.max_instances_per_app = 1;
        assert!(config.validate().is_err(), "the ceiling bounds the default");
    }

    /// Threads are opt-in at the runtime level: with the switch off there is no
    /// threaded engine, and asking for one is a typed error rather than a
    /// silent downgrade to the base engine.
    #[test]
    fn threads_are_opt_in() {
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .unwrap();
        assert!(runtime.threaded_engine().is_none());
        assert!(matches!(
            runtime.engine_for(true),
            Err(WasmError::ThreadsEngineUnavailable)
        ));
        assert!(
            wasmtime::Engine::same(runtime.engine_for(false).unwrap(), runtime.engine()),
            "the non-threaded path still gets the base engine"
        );
    }

    /// `wasm_threads` is the engine-side half of the `threads` capability: when
    /// it is on a **shared-memory** guest compiles and instantiates on the
    /// threaded engine, while the base engine still refuses it. The shared
    /// guest never touches the base engine, which keeps the scan a routing and
    /// limiting layer rather than the only barrier.
    ///
    /// Instantiation matters: `wasm_threads(true)` on its own only lets the
    /// proposal compile. Creating a shared memory needs `Config::shared_memory`,
    /// which wasmtime leaves off by default, so a compile-only assertion passed
    /// while a real threaded guest still failed to start.
    #[test]
    fn the_threads_switch_builds_a_threaded_engine_for_shared_memory() {
        let shared = r#"(component
            (core module $m
                (memory (export "mem") 1 1 shared))
            (core instance $i (instantiate $m)))"#;

        let on = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            wasm_threads: true,
            ..Default::default()
        })
        .unwrap();
        let threaded = on.threaded_engine().expect("threads were enabled");
        assert!(
            !wasmtime::Engine::same(threaded, on.engine()),
            "the threaded engine must be a separate engine"
        );
        assert!(wasmtime::Engine::same(
            on.engine_for(true).unwrap(),
            threaded
        ));
        let component = wasmtime::component::Component::new(threaded, shared)
            .expect("a shared memory must compile on the threaded engine");
        let mut store = wasmtime::Store::new(threaded, ());
        wasmtime::component::Linker::new(threaded)
            .instantiate(&mut store, &component)
            .expect("a shared memory must instantiate on the threaded engine");

        assert!(
            wasmtime::component::Component::new(on.engine(), shared).is_err(),
            "the base engine must refuse a shared memory even when threads are on"
        );

        let off = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            wasm_threads: false,
            ..Default::default()
        })
        .unwrap();
        assert!(off.threaded_engine().is_none());
        assert!(
            wasmtime::component::Component::new(off.engine(), shared).is_err(),
            "a shared memory must be refused when threads are disabled"
        );
    }

    /// The one epoch clock must tick the threaded engine too: a runaway guest
    /// on that engine has to be interrupted, not left spinning.
    #[test]
    fn the_epoch_clock_ticks_the_threaded_engine() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: true,
            epoch_increment_ms: 1,
            wasm_threads: true,
            ..Default::default()
        })
        .unwrap();
        rt.block_on(async {
            assert!(runtime.ensure_epoch_clock().is_some());
        });

        let engine = runtime.threaded_engine().unwrap().clone();
        let spin = wat::parse_str(
            r#"(module
                (func $busy nop)
                (func (export "spin")
                    (loop (call $busy) (br 0))))"#,
        )
        .expect("sample wat");
        let module = wasmtime::Module::new(&engine, spin).expect("compile spin");
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let mut store = wasmtime::Store::new(&engine, ());
            store.set_epoch_deadline(1);
            let linker = wasmtime::Linker::new(&engine);
            let instance = linker
                .instantiate(&mut store, &module)
                .expect("instantiate spin");
            let spin = instance
                .get_typed_func::<(), ()>(&mut store, "spin")
                .expect("typed func");
            let _ = tx.send(spin.call(&mut store, ()));
        });

        match rt
            .block_on(async { tokio::time::timeout(std::time::Duration::from_secs(10), rx).await })
        {
            Ok(Ok(Err(_))) => {}
            Ok(Ok(Ok(()))) => panic!("the threaded spin completed without being interrupted"),
            Ok(Err(_)) => panic!("spin thread ended without reporting"),
            Err(e) => panic!("the threaded engine's epoch clock never fired: {e}"),
        }
    }

    /// The compile knob alone is not enough: wasmtime requires
    /// `Config::shared_memory(true)` to instantiate, which `RuntimeConfig::apply`
    /// now ties to `wasm_threads`. This pins the failure a compile-only test
    /// missed.
    #[test]
    fn threads_alone_do_not_instantiate_a_shared_memory() {
        let shared = r#"(component
            (core module $m
                (memory (export "mem") 1 1 shared))
            (core instance $i (instantiate $m)))"#;

        let mut config = wasmtime::Config::new();
        config.wasm_threads(true);
        // `shared_memory` is deliberately left at its `false` default.
        let engine = wasmtime::Engine::new(&config).unwrap();

        let started = wasmtime::component::Component::new(&engine, shared).and_then(|component| {
            let mut store = wasmtime::Store::new(&engine, ());
            wasmtime::component::Linker::new(&engine)
                .instantiate(&mut store, &component)
                .map(|_| ())
        });
        assert!(
            started.is_err(),
            "without `Config::shared_memory(true)` a shared memory must not instantiate"
        );
    }

    #[test]
    fn runtime_builds_and_compiles_wasm() {
        // Epoch interrupts are left off: a store traps immediately with an
        // elapsed deadline unless `set_epoch_deadline` is called, which would
        // muddy this smoke test.
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .unwrap();
        let module_wat = r#"
            (module
              (func (export "add") (param i32 i32) (result i32)
                local.get 0
                local.get 1
                i32.add))
        "#;
        let bytes = wat::parse_str(module_wat).expect("sample wat");
        let module = wasmtime::Module::new(runtime.engine(), bytes).expect("compile");
        let mut store = wasmtime::Store::new(runtime.engine(), ());
        let linker = wasmtime::Linker::new(runtime.engine());
        let instance = linker
            .instantiate(&mut store, &module)
            .expect("instantiate");
        let add = instance
            .get_typed_func::<(i32, i32), i32>(&mut store, "add")
            .unwrap();
        assert_eq!(add.call(&mut store, (2, 40)).unwrap(), 42);
    }

    /// The clock is started at most once per runtime: a second `ensure` is a
    /// no-op, so `PluginStore::new` and the server boot seam can both call it.
    #[test]
    fn the_epoch_clock_starts_once_per_runtime() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: true,
            ..Default::default()
        })
        .unwrap();
        rt.block_on(async {
            assert!(
                runtime.ensure_epoch_clock().is_some(),
                "the first call must spawn the clock"
            );
            assert!(
                runtime.ensure_epoch_clock().is_none(),
                "a second clock would double the tick rate"
            );
            assert!(
                runtime.spawn_epoch_clock().is_none(),
                "the compatibility wrapper is the same idempotent seam"
            );
        });
    }

    /// A call from a synchronous boot path must not consume the runtime's one
    /// chance: the clock starts on the later in-runtime call.
    #[test]
    fn a_call_outside_a_runtime_leaves_the_clock_available() {
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: true,
            ..Default::default()
        })
        .unwrap();
        assert!(
            runtime.ensure_epoch_clock().is_none(),
            "there is no reactor to spawn on"
        );

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            assert!(
                runtime.ensure_epoch_clock().is_some(),
                "the earlier sync call must not have claimed the slot"
            );
        });
    }

    /// No interrupts, no clock — not even the first time.
    #[test]
    fn a_runtime_with_interrupts_off_starts_no_clock() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let runtime = SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .unwrap();
        rt.block_on(async {
            assert!(runtime.ensure_epoch_clock().is_none());
        });
    }

    #[test]
    fn an_explicit_cache_directory_wins_over_the_environment() {
        let explicit = PathBuf::from("/tmp/explicit-cache");
        assert_eq!(
            resolve_cache_directory(Some(&explicit), Some(OsString::from("/tmp/env-cache"))),
            Some(explicit)
        );
        assert_eq!(
            resolve_cache_directory(None, Some(OsString::from("/tmp/env-cache"))),
            Some(PathBuf::from("/tmp/env-cache"))
        );
        assert_eq!(
            resolve_cache_directory(None, Some(OsString::new())),
            None,
            "an empty variable means unset"
        );
        assert_eq!(resolve_cache_directory(None, None), None);
    }

    /// A fresh directory name, unique per process **and** per call, so a
    /// leftover from an earlier (possibly killed) run is never the directory
    /// under test.
    fn cache_test_dir(tag: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("ferris-wasm-{tag}-{}-{unique}", std::process::id()))
    }

    /// Remove a test directory best-effort.
    ///
    /// Wasmtime's compile-cache worker keeps writing and deleting its own files
    /// after `Module::new` returns, so an immediate `remove_dir_all` can observe
    /// the directory gaining an entry and fail with `DirectoryNotEmpty`.
    /// Cleanup is not what these tests prove; the unique name keeps a leftover
    /// from affecting the next run, so the removal is allowed to lose that race.
    fn cleanup(directory: &Path) {
        let _ = std::fs::remove_dir_all(directory);
    }

    /// An explicit directory is created, so the first compilation does not have
    /// to race the cache's own setup.
    #[test]
    fn an_explicit_cache_directory_is_created() {
        let directory = cache_test_dir("cache");
        let runtime = SharedRuntime::new(RuntimeConfig {
            compile_cache: true,
            compile_cache_dir: Some(directory.clone()),
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("an explicit cache directory must not fail the runtime");
        assert!(directory.is_dir(), "the cache directory must be created");
        // A compile with the cache installed still works.
        let bytes = wat::parse_str("(module (func (export \"f\")))").expect("wat");
        wasmtime::Module::new(runtime.engine(), bytes).expect("compile with cache");
        cleanup(&directory);
    }

    /// A path that cannot be a directory downgrades to "no cache" instead of
    /// failing the boot.
    #[test]
    fn an_unusable_cache_directory_falls_back_to_no_cache() {
        let root = cache_test_dir("nocache");
        std::fs::create_dir_all(&root).unwrap();
        let blocker = root.join("not-a-directory");
        std::fs::write(&blocker, b"x").unwrap();

        let runtime = SharedRuntime::new(RuntimeConfig {
            compile_cache: true,
            compile_cache_dir: Some(blocker.join("child")),
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("an unusable cache must warn, not fail the runtime");
        let bytes = wat::parse_str("(module (func (export \"f\")))").expect("wat");
        wasmtime::Module::new(runtime.engine(), bytes).expect("compile without a cache");
        cleanup(&root);
    }
}
