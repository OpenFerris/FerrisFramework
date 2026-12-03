//! `hooks.json` `scheduler` → the host's cron schedules.
//!
//! [`ferris_api::app_metadata`] parses and shape-validates the `scheduler` table
//! of an app hook file; this module is the deploy-time half. Each entry becomes
//! one row of the installation-wide `schedules` table, which the `scheduler`
//! role loads on boot. Firing never calls the app inline: the cron tick enqueues
//! a normal job on the default queue and the app worker resolves it
//! ([`SchedulerHookJob`]), so retries and the dead-letter queue are the job
//! system's own.
//!
//! # Identity and idempotency
//!
//! A schedule's id is derived from `(app, handler, cadence)`, not minted at
//! random: running `app install`, `site install-app`, `migrate` or a boot again
//! upserts the same row instead of adding a second schedule. A cadence change is
//! therefore a different schedule (the old one is pruned), while re-applying an
//! unchanged file is a no-op that preserves the run counters, the enabled flag
//! and `next_run`.
//!
//! Every row this module writes carries the [`HOOKS_SOURCE_TAG`] tag and the
//! `plugin:<app>` tag the scheduler already uses to attribute a job's principal,
//! and its id starts with `app-hook-`. Those three facts are the ownership test
//! used to prune the rows an app no longer declares; schedules created through
//! `jobs.schedule` (runtime API, random UUID id) are never touched.
//!
//! # Queue and timezone
//!
//! The row is written with an **empty** queue: the deployment's default queue is
//! an operator setting (`[jobs] default_queue`) the CLI does not own, so the
//! running [`ferris_scheduler::Scheduler`] stamps it when it loads the row —
//! which is also the process that enqueues it. `next_run` is left unset for the
//! same reason: the scheduler resolves the cron expression in the configured
//! `[scheduler] timezone` (including DST) and persists the UTC instant.
//!
//! # `server_script:<name>`
//!
//! `hooks.json` doc events may name a `Server Script` row, but its `scheduler`
//! table may not: `ferris_api::app_metadata::validate` rejects
//! `server_script:` there with a typed `InvalidHandler` before this module runs
//! (a script row only runs on a document event or as an `API` method, and the
//! scheduler needs a published method). [`plan`] repeats the refusal so a future
//! contract change cannot silently register an unrunnable schedule.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use ferris_api::app_metadata::HooksFile;
use ferris_core::{Error, Result, ValidationError, Value};
use ferris_db::Db;
use ferris_scheduler::{Schedule, ScheduleConfig, ScheduleKind, ScheduleStore};
use sha2::{Digest, Sha256};

/// Tag every schedule this module owns carries.
pub const HOOKS_SOURCE_TAG: &str = "hooks.json";

/// The job name every `hooks.json` scheduler entry enqueues.
///
/// The scheduler row is installation-wide, but this route is shared: the app,
/// the handler and the cadence travel in the job payload, and
/// [`SchedulerHookJob`] is the one handler the app worker registers for it.
pub const SCHEDULER_JOB_NAME: &str = "ferris.app-hooks.scheduler";

/// Prefix of the deterministic schedule ids this module writes.
const SCHEDULE_ID_PREFIX: &str = "app-hook-";

/// The longest `schedules.name` a declaration is truncated to.
///
/// The column is `VARCHAR(255)`; a display name that long is already unusable,
/// and truncating here keeps a pathological handler from failing the migrate.
const MAX_NAME_CHARS: usize = 240;

/// Plan the schedules one app's `hooks.json` declares.
///
/// Pure except for validation: no database is touched, so the caller can run it
/// before applying any metadata and abort the whole pass on a bad cadence.
/// `None` means the world ships no `hooks.json`, which plans to the empty set —
/// the same pass then prunes the schedules a previous file used to declare.
///
/// # Errors
///
/// An unsupported cadence (`all` is the scheduler's tick, not an app cadence),
/// an invalid cron expression, or a `server_script:` handler.
pub fn plan(app: &str, hooks: Option<&HooksFile>) -> Result<Vec<Schedule>> {
    let Some(hooks) = hooks else {
        return Ok(Vec::new());
    };

    let mut schedules = Vec::new();
    let mut seen = BTreeSet::new();
    for (cadence, handlers) in &hooks.scheduler {
        let cadence = cadence.trim();
        let kind = ScheduleKind::parse(cadence)?;
        if kind == ScheduleKind::All {
            return Err(Error::Validation(ValidationError::Invalid(format!(
                "app `{app}`: scheduler cadence `all` is the scheduler's own tick; \
                 name a fixed cadence (hourly, daily, weekly, monthly, yearly) or a cron expression"
            ))));
        }
        let cron = kind.to_cron()?;

        for handler in handlers {
            let handler = handler.trim();
            if handler.is_empty() {
                return Err(Error::Validation(ValidationError::Invalid(format!(
                    "app `{app}`: scheduler cadence `{cadence}` names an empty handler"
                ))));
            }
            if handler.starts_with("server_script:") {
                return Err(Error::Validation(ValidationError::Invalid(format!(
                    "app `{app}`: scheduler handler `{handler}` cannot run from a job; \
                     `hooks.json` scheduler entries must name a published method (`app.module.function`)"
                ))));
            }

            // The same handler named twice under one cadence is one schedule,
            // not two rows with the same id.
            let schedule = schedule_for(app, handler, cadence, &cron);
            if seen.insert(schedule.id.clone()) {
                schedules.push(schedule);
            }
        }
    }
    Ok(schedules)
}

/// Build one schedule row from a declaration.
fn schedule_for(app: &str, handler: &str, cadence: &str, cron: &str) -> Schedule {
    let payload = Value::Object(HashMap::from([
        ("app".to_string(), Value::from(app)),
        ("handler".to_string(), Value::from(handler)),
        ("cadence".to_string(), Value::from(cadence)),
    ]));
    let metadata = HashMap::from([
        ("source".to_string(), Value::from(HOOKS_SOURCE_TAG)),
        ("app".to_string(), Value::from(app)),
        ("handler".to_string(), Value::from(handler)),
        ("cadence".to_string(), Value::from(cadence)),
    ]);

    let mut schedule = Schedule::new(
        display_name(app, handler, cadence),
        ScheduleConfig {
            cron_expression: cron.to_string(),
            // The job name is the worker's exact-match route to
            // `SchedulerHookJob`; the app and handler travel in the payload.
            job_name: SCHEDULER_JOB_NAME.to_string(),
            payload,
            // Stamped with the deployment's default queue by the scheduler
            // when it loads the row (see the module header).
            queue: String::new(),
            tags: vec![HOOKS_SOURCE_TAG.to_string(), format!("plugin:{app}")],
            metadata,
            ..ScheduleConfig::default()
        },
    );
    schedule.id = schedule_id(app, handler, cadence);
    schedule
}

/// A bounded, human-readable name for the `schedules.name` column.
fn display_name(app: &str, handler: &str, cadence: &str) -> String {
    let name = format!("{app}: {handler} ({cadence})");
    if name.chars().count() > MAX_NAME_CHARS {
        name.chars().take(MAX_NAME_CHARS).collect()
    } else {
        name
    }
}

/// The deterministic id of an app schedule: `(app, handler, cadence)`.
fn schedule_id(app: &str, handler: &str, cadence: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(app.as_bytes());
    hasher.update([0]);
    hasher.update(handler.as_bytes());
    hasher.update([0]);
    hasher.update(cadence.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        // Writing to a `String` cannot fail; the result is ignored rather than
        // unwrapped on a path that runs during a migration.
        let _ = write!(hex, "{byte:02x}");
    }
    format!("{SCHEDULE_ID_PREFIX}{hex}")
}

/// Whether `schedule` is one of `app`'s `hooks.json` rows.
fn is_hook_schedule(schedule: &Schedule, app: &str) -> bool {
    let plugin_tag = format!("plugin:{app}");
    // The id prefix is the strongest signal: a runtime schedule's id is a
    // random UUID, so even a guest that copies the two tags cannot make its
    // `jobs.schedule` row look like a file declaration.
    schedule.id.starts_with(SCHEDULE_ID_PREFIX)
        && schedule
            .config
            .tags
            .iter()
            .any(|tag| tag == HOOKS_SOURCE_TAG)
        && schedule.config.tags.iter().any(|tag| tag == &plugin_tag)
}

/// Whether the stored configuration already says what the file says.
///
/// Used to skip the write on every boot: the row keeps its `updated_at` and the
/// pass stays a true no-op instead of touching every schedule.
fn same_config(stored: &ScheduleConfig, planned: &ScheduleConfig) -> bool {
    // An empty queue is "the deployment's default": the scheduler already
    // stamped the real name on the row, so a second pass must not see a change
    // and rewrite it on every boot.
    stored.cron_expression == planned.cron_expression
        && stored.job_name == planned.job_name
        && stored.payload == planned.payload
        && (planned.queue.is_empty() || stored.queue == planned.queue)
        && stored.priority == planned.priority
        && stored.timeout == planned.timeout
        && stored.max_retries == planned.max_retries
        && stored.tags == planned.tags
        && stored.metadata == planned.metadata
}

/// Carry the runtime half of an existing row into the planned one.
///
/// A redeploy may change the cron or the payload, but it must not reset the
/// scheduler's own bookkeeping: the counters, the last error and (when the cron
/// did not move) the next deadline belong to the running install. The id
/// includes the cadence, so a cron change arrives as a different id and never
/// reaches this path; the guard is still explicit.
fn merge_runtime(mut planned: Schedule, stored: &Schedule) -> Schedule {
    if planned.config.queue.is_empty() {
        planned.config.queue = stored.config.queue.clone();
    }
    planned.created_at = stored.created_at;
    planned.enabled = stored.enabled;
    planned.last_run = stored.last_run;
    planned.run_count = stored.run_count;
    planned.failure_count = stored.failure_count;
    planned.last_error = stored.last_error.clone();
    planned.next_run = if stored.config.cron_expression == planned.config.cron_expression {
        stored.next_run
    } else {
        None
    };
    planned
}

/// Apply one app's planned schedules and prune the rows it no longer declares.
///
/// `pool` is the site database the scheduler itself reads. The schedules table
/// is initialised here so a migrate over a fresh install does not depend on a
/// scheduler process having booted once.
///
/// # Errors
///
/// A table that cannot be prepared or a row that cannot be read, written or
/// deleted. Nothing is skipped silently: a declaration that cannot be persisted
/// fails the pass.
pub async fn apply(pool: &Db, app: &str, schedules: Vec<Schedule>) -> Result<()> {
    let store = ScheduleStore::new(pool.clone());
    store.init().await?;
    let stored = store.list().await?;
    let desired: BTreeSet<String> = schedules
        .iter()
        .map(|schedule| schedule.id.clone())
        .collect();

    for planned in schedules {
        match stored.iter().find(|schedule| schedule.id == planned.id) {
            Some(existing) if same_config(&existing.config, &planned.config) => {}
            Some(existing) => store.save(&merge_runtime(planned, existing)).await?,
            None => store.save(&planned).await?,
        }
    }

    // A handler removed from the file stops firing on the next pass. Only rows
    // this module wrote and this app owns are eligible: a `jobs.schedule` row
    // (no source tag) or another app's entry is left alone.
    for stale in stored
        .iter()
        .filter(|schedule| is_hook_schedule(schedule, app) && !desired.contains(&schedule.id))
    {
        store.delete(&stale.id).await?;
    }

    Ok(())
}

/// The worker handler for [`SCHEDULER_JOB_NAME`]: one `hooks.json` schedule
/// firing.
///
/// The scheduler tick only enqueues; this runs on the app worker, so a slow or
/// failing method retries with the queue's backoff and eventually lands in the
/// dead-letter queue instead of blocking every other schedule.
///
/// The job carries `app`, `handler` and `cadence` in its payload and
/// `created_by = app:<name>` (stamped by the scheduler from the `plugin:<app>`
/// tag). The principal is resolved through the plugin store — exactly like
/// [`crate::background::PluginJobHandler`] — and bound as the ambient user of
/// the method call, so the method's policy and every document read it makes see
/// the app's approved service roles. `MethodRegistry::call` has no guest budget
/// of its own, so the worker's timeout is the one that bounds a run. The method
/// receives the schedule payload (`app`, `handler`, `cadence`) plus `job_id` and
/// `attempt`, so it can log the run without trusting the clock.
#[cfg(all(feature = "jobs", feature = "wasm"))]
pub struct SchedulerHookJob {
    plugins: std::sync::Arc<ferris_wasm::PluginStore>,
}

#[cfg(all(feature = "jobs", feature = "wasm"))]
impl SchedulerHookJob {
    #[must_use]
    pub const fn new(plugins: std::sync::Arc<ferris_wasm::PluginStore>) -> Self {
        Self { plugins }
    }
}

/// Resolve the method one scheduler payload invokes.
///
/// A method handler must name the app's own chain (`app.module.function`), the
/// same rule [`crate::app_hooks::check_methods`] applies at install. A
/// `server_script:<name>` handler maps to the `script.<name>` method an `API`
/// row declares; the contract currently rejects that spelling in `hooks.json`
/// (see the module header), so reaching it means the payload was forged or the
/// contract changed — either way it is resolved explicitly instead of guessed.
#[cfg(all(feature = "jobs", feature = "wasm"))]
fn scheduled_method(app: &str, handler: &str) -> ferris_core::Result<String> {
    if let Some(name) = handler.strip_prefix(crate::app_hooks::SERVER_SCRIPT_PREFIX) {
        let name = name.trim();
        if name.is_empty() {
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(
                    "a `server_script:` scheduler handler needs a script name".to_string(),
                ),
            ));
        }
        return Ok(format!("script.{name}"));
    }
    if handler.starts_with(&format!("{app}.")) {
        return Ok(handler.to_string());
    }
    Err(ferris_core::Error::Authz(
        ferris_core::AuthzError::PermissionDenied {
            action: "run a scheduler hook".to_string(),
            resource: format!("method `{handler}` (not owned by app `{app}`)"),
        },
    ))
}

#[cfg(all(feature = "jobs", feature = "wasm"))]
#[async_trait::async_trait]
impl ferris_jobs::JobHandler for SchedulerHookJob {
    type Payload = Value;
    type Output = Value;

    fn job_name(&self) -> &'static str {
        SCHEDULER_JOB_NAME
    }

    async fn handle(
        &self,
        payload: Value,
        ctx: ferris_jobs::JobContext,
    ) -> ferris_core::Result<Value> {
        let app = payload
            .get("app")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|app| !app.is_empty())
            .ok_or_else(|| {
                ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(
                    "a scheduler hook job needs an `app`".to_string(),
                ))
            })?
            .to_string();
        let handler = payload
            .get("handler")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|handler| !handler.is_empty())
            .ok_or_else(|| {
                ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(
                    "a scheduler hook job needs a `handler`".to_string(),
                ))
            })?
            .to_string();

        // `created_by` is the app the host registered. A payload claiming
        // another app must not borrow its identity: the schedule file and the
        // row are the source of truth, the job body is not.
        if let Some(owner) = ctx
            .user_id
            .as_deref()
            .and_then(|user| user.strip_prefix(ferris_wasm::service_identity::SERVICE_USER_PREFIX))
            && owner != app
        {
            return Err(ferris_core::Error::Authz(
                ferris_core::AuthzError::PermissionDenied {
                    action: "run a scheduler hook".to_string(),
                    resource: format!(
                        "app `{app}` (job principal is `{}`)",
                        ctx.user_id.as_deref().unwrap_or_default()
                    ),
                },
            ));
        }

        let principal = ctx.user_id.clone().unwrap_or_else(|| format!("app:{app}"));
        let user = self
            .plugins
            .resolve_job_user(&principal)
            .await
            .map_err(|error| {
                ferris_core::Error::Job(ferris_core::JobError::Failed(error.to_string()))
            })?;
        let method = scheduled_method(&app, &handler)?;

        let mut params = match payload {
            Value::Object(map) => map,
            _ => HashMap::new(),
        };
        params.insert("job_id".to_string(), Value::from(ctx.job_id.clone()));
        params.insert("attempt".to_string(), Value::from(i64::from(ctx.attempt)));

        let methods = crate::app_hooks::live_methods().ok_or_else(|| {
            ferris_core::Error::Job(ferris_core::JobError::Failed(format!(
                "no live method registry in this process: the scheduler hook `{handler}` \
                 of app `{app}` cannot run"
            )))
        })?;
        ferris_document::with_job(Some(ctx.job_id.clone()), async {
            ferris_document::with_user(Some(user), methods.call(&method, Value::Object(params)))
                .await
        })
        .await
    }
}
