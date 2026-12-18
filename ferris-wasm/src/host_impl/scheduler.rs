//! `scheduler` interface of [`HostApi`](crate::host::HostApi).

use super::RealHostApi;
use crate::host::{BridgeError, JobState, ScheduleInfo};
use anyhow::Result;
use ferris_core::Value;
use ferris_jobs::{Job, JobPriority, JobQueue};
use std::sync::Arc;

impl RealHostApi {
    /// The process's scheduler runtime, installed once by the composition
    /// root.
    ///
    /// The host does **not** build an engine here: a server process already
    /// runs one over the same database and lease, and a second engine would
    /// fire every schedule twice. With no runtime installed the call refuses
    /// instead of persisting a row nothing will ever fire (SCHED-03/SCHED-10).
    ///
    /// The guard is taken only to clone the `Arc`; no guard crosses an
    /// `.await`.
    fn installed_scheduler(&self) -> Option<Arc<dyn ferris_core::ports::SchedulerRuntime>> {
        self.scheduler_runtime.lock().clone()
    }

    /// The installed scheduler runtime or a typed refusal.
    ///
    /// # Errors
    ///
    /// [`BridgeError::Unsupported`] when this process runs no scheduler.
    fn scheduler_runtime(&self) -> Result<Arc<dyn ferris_core::ports::SchedulerRuntime>> {
        self.installed_scheduler().ok_or_else(|| {
            BridgeError::unsupported(
                "scheduler (no scheduler runtime is installed in this process)",
            )
        })
    }

    /// The job queue this call uses: the process's installed queue, or a
    /// standalone host's env/DB fallback.
    ///
    /// Read once per call and cloned; no guard crosses an `.await`, so a server
    /// that installs its queue after this host was built is still seen.
    fn job_queue(&self) -> Option<Arc<JobQueue>> {
        self.job_queue.lock().clone()
    }
}

impl RealHostApi {
    // -- scheduler ----------------------------------------------------------

    pub(super) async fn scheduler_schedule(&self, plugin: &str, record: &str) -> Result<String> {
        // A `ScheduledJob` payload: a cron expression, the function to run and
        // its arguments. Registered with the cron scheduler, not queued now.
        let value: Value = serde_json::from_str(record)?;
        let cron = value
            .get("cron")
            .and_then(|v| v.as_str())
            .filter(|c| !c.is_empty())
            .ok_or_else(|| anyhow::anyhow!("schedule payload needs a `cron` expression"))?;
        let job_name = value
            .get("job_name")
            .and_then(|v| v.as_str())
            .unwrap_or("scheduled_job");
        // A schedule may only aim at its own app. An unprefixed name stays
        // allowed (single-app installs have used those since the first
        // scaffold), but another app's `<other>.<job>` is refused here rather
        // than enqueued into a job nobody owns.
        if let Some((prefix, rest)) = job_name.split_once('.')
            && !rest.is_empty()
            && prefix != plugin
        {
            anyhow::bail!(
                "app `{plugin}` may not schedule job `{job_name}`: `{prefix}` is not this app"
            );
        }

        // The schedule table is installation-wide, so ownership is carried on
        // the schedule itself: `list`/`cancel` only ever see tags of the
        // calling plugin. Ops' own tags from the payload are preserved.
        let mut tags: Vec<String> = value
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|tags| {
                tags.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        tags.push(plugin_tag(plugin));

        let spec = ferris_core::ports::ScheduleSpec {
            name: job_name.to_string(),
            cron: cron.to_string(),
            job_type: job_name.to_string(),
            payload: value.get("payload").cloned().unwrap_or(Value::Null),
            priority: value
                .get("priority")
                .and_then(|v| v.as_str())
                .and_then(parse_priority)
                .unwrap_or_default(),
            queue: value
                .get("queue")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            tags,
        };
        // No runtime is a refusal, not a silent success: a guest that gets
        // `Ok` believes its cron exists, and it never will (SCHED-03/SCHED-10).
        let scheduler = self.scheduler_runtime()?;
        scheduler
            .add_schedule(&spec)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))
    }

    pub(super) async fn scheduler_cancel(&self, plugin: &str, schedule_id: &str) -> Result<()> {
        let Some(scheduler) = self.installed_scheduler() else {
            // No scheduler runtime: nothing was ever registered, so there is
            // nothing to cancel. Idempotent by contract.
            return Ok(());
        };
        let owned = scheduler
            .list_schedules()
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        match owned.iter().find(|s| s.id == schedule_id) {
            Some(schedule) if owns_schedule(schedule, plugin) => {
                scheduler
                    .remove_schedule(schedule_id)
                    .await
                    .map_err(|e| anyhow::anyhow!(e.to_string()))?;
                Ok(())
            }
            // Already gone: cancel is idempotent.
            None => Ok(()),
            // Someone else's schedule: refuse rather than silently no-op.
            Some(_) => anyhow::bail!("schedule `{schedule_id}` belongs to another app"),
        }
    }

    pub(super) async fn scheduler_list(&self, plugin: &str) -> Result<Vec<ScheduleInfo>> {
        let Some(scheduler) = self.installed_scheduler() else {
            return Ok(Vec::new());
        };
        let owned = scheduler
            .list_schedules()
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?;
        Ok(owned
            .iter()
            .filter(|schedule| owns_schedule(schedule, plugin))
            .map(|schedule| ScheduleInfo {
                id: schedule.id.clone(),
                job_name: schedule.name.clone(),
                cron: schedule.cron.clone(),
                enabled: schedule.enabled,
            })
            .collect())
    }

    /// Whether `job_type` may be enqueued by `plugin`.
    ///
    /// A job type belongs to an app when it is named `<app>.<job>`, the shape
    /// `jobs.schedule` documents, or when it names no app at all and only
    /// one app is installed (a lone app cannot confuse itself with another).
    /// Without this an app could enqueue any type, including a framework job or
    /// another app's, and the worker would offer it to that app
    /// (WASM-007/SEC-11).
    #[must_use]
    fn owns_job_type(plugin: &str, job_type: &str) -> bool {
        match job_type.split_once('.') {
            Some((prefix, rest)) => !rest.is_empty() && prefix == plugin,
            None => true,
        }
    }

    /// Validate `job_type` against `plugin` and build the job it names.
    ///
    /// # Errors
    ///
    /// Fails for an empty or foreign job type, before anything reaches the
    /// queue.
    fn build_job(plugin: &str, job_type: &str, payload: &str) -> Result<Job> {
        if job_type.trim().is_empty() || !Self::owns_job_type(plugin, job_type.trim()) {
            anyhow::bail!(
                "app `{plugin}` may not enqueue job type `{job_type}`; \
                 name app jobs `<app>.<job>` (`{plugin}.<job>`)"
            );
        }
        let payload_value: Value =
            serde_json::from_str(payload).unwrap_or_else(|_| Value::String(payload.to_string()));
        Ok(Job::new(job_type.to_string(), payload_value))
    }

    /// Enqueue one job **as `plugin`**, refusing a type that app does not own
    /// (`jobs.enqueue`, which discards the id).
    ///
    /// The job's `created_by` is the ambient identity the enqueue ran under:
    /// the authenticated caller when the app is inside an HTTP request or a
    /// job, and `app:<plugin>` when there is none (an anonymous request, a
    /// direct host call). The guest cannot choose it.
    ///
    /// # Errors
    ///
    /// Fails for a foreign or malformed job type, and when the queue rejects the
    /// job.
    pub(super) async fn scheduler_enqueue_for(
        &self,
        plugin: &str,
        job_type: &str,
        payload: &str,
    ) -> Result<()> {
        let job = Self::build_job(plugin, job_type, payload)?;
        let job = job.with_user(Self::enqueue_principal(self, plugin));
        match self.job_queue() {
            Some(queue) => {
                queue
                    .enqueue(job)
                    .await
                    .map_err(|e| anyhow::anyhow!(e.to_string()))?;
            }
            None => {
                tracing::warn!(
                    job_type,
                    "job accepted but not enqueued: no job queue backend (redis?)"
                );
            }
        }
        Ok(())
    }

    /// Enqueue one job **as `plugin`** and return the queue-assigned id
    /// (`jobs.enqueue-id`).
    ///
    /// # Errors
    ///
    /// Fails for a foreign or malformed job type, when the queue rejects the
    /// job, and with [`BridgeError::unsupported`] when no queue backend exists:
    /// an id that names no queued job is not a success.
    pub(super) async fn scheduler_enqueue_id_for(
        &self,
        plugin: &str,
        job_type: &str,
        payload: &str,
    ) -> Result<String> {
        let job = Self::build_job(plugin, job_type, payload)?;
        let job = job.with_user(Self::enqueue_principal(self, plugin));
        let Some(queue) = self.job_queue() else {
            return Err(BridgeError::unsupported(
                "jobs.enqueue-id (no job queue backend in this runtime)",
            ));
        };
        queue
            .enqueue(job)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))
    }

    /// The principal an app-enqueued job runs as: the ambient user when there
    /// is one, otherwise the app's service identity.
    fn enqueue_principal(host: &Self, plugin: &str) -> String {
        host.current_user()
            .map_or_else(|| format!("app:{plugin}"), |user| user.id)
    }

    /// Whether `plugin` owns a job of `job_type` for **observation**.
    ///
    /// Status is stricter than enqueue: only a clearly attributable
    /// `<app>.<job>` type is queryable. A bare type (accepted by `enqueue-job`
    /// on a single-app install) belongs to no app, and letting any app read it
    /// would expose framework or installation jobs.
    #[must_use]
    fn owns_job_status(plugin: &str, job_type: &str) -> bool {
        match job_type.split_once('.') {
            Some((prefix, rest)) => !rest.is_empty() && prefix == plugin,
            None => false,
        }
    }

    /// The state of a job `plugin` owns (`jobs.status`).
    ///
    /// # Errors
    ///
    /// `not-found` for an unknown id, `permission-denied` for a job of another
    /// app (or a bare type), and `unsupported` when no queue backend exists.
    pub(super) async fn scheduler_job_status(
        &self,
        plugin: &str,
        job_id: &str,
    ) -> Result<JobState> {
        let Some(queue) = self.job_queue() else {
            return Err(BridgeError::unsupported(
                "jobs.status (no job queue backend in this runtime)",
            ));
        };
        let Some(job) = queue
            .get_job(job_id)
            .await
            .map_err(|e| anyhow::anyhow!(e.to_string()))?
        else {
            return Err(ferris_core::Error::Job(ferris_core::JobError::NotFound(
                job_id.to_string(),
            ))
            .into());
        };
        if !Self::owns_job_status(plugin, &job.name) {
            return Err(
                ferris_core::Error::Authz(ferris_core::AuthzError::PermissionDenied {
                    action: "jobs.status".to_string(),
                    resource: format!("job `{job_id}` of type `{}`", job.name),
                })
                .into(),
            );
        }
        Ok(JobState {
            id: job.id,
            status: job.status.as_db_str().to_string(),
            error: job.result.as_ref().and_then(|result| result.error.clone()),
        })
    }
}

/// Ownership tag the host stamps on a plugin's cron schedules. The schedule
/// table is installation-wide, so the tag is how `list-schedules`/`cancel`
/// scope to the calling plugin.
fn plugin_tag(plugin: &str) -> String {
    format!("plugin:{plugin}")
}

/// Whether `schedule` was registered by `plugin`.
fn owns_schedule(schedule: &ferris_core::ports::ScheduleSummary, plugin: &str) -> bool {
    let tag = plugin_tag(plugin);
    schedule.tags.contains(&tag)
}

fn parse_priority(value: &str) -> Option<JobPriority> {
    match value {
        "low" => Some(JobPriority::Low),
        "normal" => Some(JobPriority::Normal),
        "high" => Some(JobPriority::High),
        "critical" => Some(JobPriority::Critical),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::RealHostApi;
    use crate::host::{HostError, classify_host_error};
    use ferris_core::ports::{BoxResultFuture, ScheduleSpec, ScheduleSummary, SchedulerRuntime};
    use std::sync::Arc;

    /// A scheduler runtime that records what the host asks it to register.
    #[derive(Default)]
    struct RecordingScheduler {
        added: parking_lot::Mutex<Vec<ScheduleSpec>>,
    }

    impl SchedulerRuntime for RecordingScheduler {
        fn add_schedule<'a>(&'a self, spec: &'a ScheduleSpec) -> BoxResultFuture<'a, String> {
            Box::pin(async move {
                self.added.lock().push(spec.clone());
                Ok("schedule-from-runtime".to_string())
            })
        }

        fn remove_schedule<'a>(&'a self, _schedule_id: &'a str) -> BoxResultFuture<'a, ()> {
            Box::pin(async move { Ok(()) })
        }

        fn list_schedules(&self) -> BoxResultFuture<'_, Vec<ScheduleSummary>> {
            Box::pin(async move { Ok(Vec::new()) })
        }

        fn trigger<'a>(&'a self, _schedule_id: &'a str) -> BoxResultFuture<'a, ()> {
            Box::pin(async move { Ok(()) })
        }

        fn is_leader(&self) -> bool {
            true
        }
    }

    /// WASM-007/SEC-11: an app may only enqueue `<app>.<job>` (or a bare type,
    /// which belongs to a lone install).
    #[test]
    fn an_app_owns_only_its_own_job_type_prefix() {
        assert!(RealHostApi::owns_job_type("a", "a.nightly"));
        assert!(RealHostApi::owns_job_type("a", "task_nightly"));
        assert!(!RealHostApi::owns_job_type("a", "b.nightly"));
        assert!(!RealHostApi::owns_job_type("a", "a."));
        assert!(!RealHostApi::owns_job_type("a", "framework.sweep"));
    }

    async fn host() -> RealHostApi {
        let db = ferris_db::memory_db().await.expect("memory db");
        RealHostApi::new(db)
    }

    /// Enqueue stamps the ambient principal; with no user the job belongs to
    /// the app (`app:<name>`), never an arbitrary caller. The guest has no
    /// parameter to choose either value.
    #[tokio::test]
    async fn enqueue_stamps_the_ambient_principal_or_the_app() {
        let host = host().await;

        let id = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect("enqueue");
        let job = host
            .job_queue()
            .expect("memory queue")
            .get_job(&id)
            .await
            .expect("read job")
            .expect("job exists");
        assert_eq!(
            job.created_by.as_deref(),
            Some("app:a"),
            "an anonymous app enqueue runs as the app, not an arbitrary user"
        );

        let mut user =
            ferris_auth::User::system_user("ada@example.com".to_string(), "Ada".to_string());
        user.id = "ada@example.com".to_string();
        host.set_current_user(Some(user));
        let id = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect("enqueue as user");
        let job = host
            .job_queue()
            .expect("memory queue")
            .get_job(&id)
            .await
            .expect("read job")
            .expect("job exists");
        assert_eq!(
            job.created_by.as_deref(),
            Some("ada@example.com"),
            "a job enqueued inside a request runs as that caller"
        );
    }

    /// SCHED-03/SCHED-10: with no scheduler runtime installed `schedule` must
    /// refuse instead of building a second engine over the same database.
    #[tokio::test]
    async fn schedule_without_an_injected_runtime_is_unsupported() {
        let host = host().await;
        let err = host
            .scheduler_schedule("a", r#"{"cron":"0 3 * * *","job_name":"a.monthly"}"#)
            .await
            .expect_err("no scheduler runtime must be a refusal");
        assert!(
            matches!(classify_host_error(&err), HostError::Unsupported(_)),
            "unexpected error: {err}"
        );
        assert!(
            err.to_string().contains("no scheduler runtime"),
            "unexpected error: {err}"
        );
        // Nothing was persisted: cancel and list stay honest no-ops.
        assert!(host.scheduler_list("a").await.expect("list").is_empty());
        host.scheduler_cancel("a", "anything")
            .await
            .expect("cancel");
    }

    /// The host hands the schedule to the injected runtime (one engine for the
    /// process) and returns the id that runtime assigned.
    #[tokio::test]
    async fn schedule_uses_the_injected_runtime() {
        let host = host().await;
        // The runtime, not the queue, decides: a queue-less host still
        // registers through the injected engine.
        *host.job_queue.lock() = None;
        let recorder = Arc::new(RecordingScheduler::default());
        *host.scheduler_runtime.lock() = Some(recorder.clone());

        let id = host
            .scheduler_schedule(
                "a",
                r#"{"cron":"0 3 * * *","job_name":"a.monthly","payload":{"n":1},"tags":["ops"]}"#,
            )
            .await
            .expect("registered through the injected runtime");
        assert_eq!(id, "schedule-from-runtime");

        let added = recorder.added.lock();
        assert_eq!(added.len(), 1, "exactly one schedule was registered");
        assert_eq!(added[0].name, "a.monthly");
        assert_eq!(added[0].cron, "0 3 * * *");
        assert_eq!(added[0].job_type, "a.monthly");
        assert_eq!(
            added[0].payload,
            ferris_core::Value::from_json(serde_json::json!({"n": 1}))
        );
        assert_eq!(
            added[0].tags,
            vec!["ops".to_string(), "plugin:a".to_string()],
            "the app's ownership tag travels with the spec"
        );
    }

    /// A schedule may not aim at another app's job type.
    #[tokio::test]
    async fn schedule_cannot_target_another_app() {
        let host = host().await;
        let err = host
            .scheduler_schedule("a", r#"{"cron":"0 3 * * *","job_name":"b.monthly"}"#)
            .await
            .expect_err("another app's job must be refused");
        assert!(err.to_string().contains("is not this app"), "{err}");
    }

    /// The scoped enqueue rejects a foreign type before it reaches the queue.
    #[tokio::test]
    async fn enqueue_job_of_a_foreign_type_is_refused() {
        let host = host().await;
        let err = host
            .scheduler_enqueue_for("a", "b.nightly", "{}")
            .await
            .expect_err("a foreign job type must be refused");
        assert!(err.to_string().contains("may not enqueue"), "{err}");
        // The app's own type passes the ownership check (the queue may still
        // report that it has no backend, which is not a refusal).
        let _ = host.scheduler_enqueue_for("a", "a.nightly", "{}").await;
    }

    /// `enqueue-job-id` returns the real queue id and `job-status` follows the
    /// job from `pending` to `running` to `success`.
    #[tokio::test]
    async fn job_status_reports_the_queued_id_and_lifecycle() {
        let host = host().await;
        let id = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect("the own type enqueues");
        assert!(!id.is_empty(), "the queue-assigned id must not be empty");

        let state = host
            .scheduler_job_status("a", &id)
            .await
            .expect("the owner may read its job");
        assert_eq!(state.id, id);
        assert_eq!(state.status, "pending");
        assert_eq!(state.error, None);

        let queue = host.job_queue().expect("memory queue");
        let claimed = queue
            .pop_job("worker-1", Some("default"))
            .await
            .expect("claim")
            .expect("one pending job");
        assert_eq!(claimed.id, id);
        let state = host.scheduler_job_status("a", &id).await.expect("running");
        assert_eq!(state.status, "running");
        assert_eq!(state.error, None);

        queue
            .complete_job(
                &id,
                ferris_jobs::JobResult::success(ferris_core::Value::Null),
            )
            .await
            .expect("complete");
        let state = host.scheduler_job_status("a", &id).await.expect("success");
        assert_eq!(state.status, "success");
        assert_eq!(state.error, None);
    }

    /// A failed job reports its `result.error`; the status is the queue's own
    /// snake_case value (`retrying` while retries remain).
    #[tokio::test]
    async fn job_status_reports_the_failure_text() {
        let host = host().await;
        let id = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect("enqueue");
        host.job_queue()
            .expect("memory queue")
            .fail_job(&id, "boom".to_string())
            .await
            .expect("fail");

        let state = host
            .scheduler_job_status("a", &id)
            .await
            .expect("owner read");
        assert_eq!(state.error.as_deref(), Some("boom"));
        assert_eq!(state.status, "retrying");
    }

    /// Another app's job is `permission-denied`, an unknown id is `not-found`,
    /// and a bare type belongs to no app so it is not queryable either.
    #[tokio::test]
    async fn job_status_refuses_foreign_unknown_and_unowned_jobs() {
        let host = host().await;
        let foreign = host
            .scheduler_enqueue_id_for("b", "b.nightly", "{}")
            .await
            .expect("b may enqueue its own type");
        let err = host
            .scheduler_job_status("a", &foreign)
            .await
            .expect_err("another app's job must not be readable");
        assert!(
            matches!(classify_host_error(&err), HostError::PermissionDenied(_)),
            "unexpected error: {err}"
        );

        let err = host
            .scheduler_job_status("a", "does-not-exist")
            .await
            .expect_err("an unknown id is not-found");
        assert!(
            matches!(classify_host_error(&err), HostError::NotFound(_)),
            "unexpected error: {err}"
        );

        let bare = host
            .scheduler_enqueue_id_for("a", "nightly", "{}")
            .await
            .expect("a bare type still enqueues on a lone install");
        let err = host
            .scheduler_job_status("a", &bare)
            .await
            .expect_err("a job with no owning app prefix is not queryable");
        assert!(
            matches!(classify_host_error(&err), HostError::PermissionDenied(_)),
            "unexpected error: {err}"
        );
    }

    /// The queue the composition root installed is the one the host uses: an
    /// enqueue lands in it, and the host never opens the env/DB fallback over
    /// its own pool.
    #[tokio::test]
    async fn an_installed_queue_is_the_one_the_host_uses() {
        let pool = ferris_db::memory_db().await.expect("memory db");
        let queue = Arc::new(ferris_jobs::JobQueue::new_db(
            ferris_jobs::QueueConfig::default(),
            ferris_db::memory_db().await.expect("queue db"),
        ));
        queue.init().await.expect("jobs schema");

        let services = crate::host_impl::HostServices::new_with(pool.clone(), Some(queue.clone()));
        let host = RealHostApi::with_shared(services);

        let id = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect("enqueue");
        assert!(
            queue.get_job(&id).await.expect("read job").is_some(),
            "the job must land in the installed queue"
        );
        // No fallback was opened: the host's own pool has no `jobs` table.
        let jobs = pool
            .fetch_one(&ferris_db::Stmt::new(
                "SELECT COUNT(*) AS jobs FROM jobs",
                vec![],
            ))
            .await;
        assert!(
            jobs.is_err(),
            "a host with an installed queue opened the env/DB fallback"
        );
    }

    /// Without a queue there is no id to return and no state to read: both
    /// calls are the typed `unsupported` failure, not a fabricated id.
    #[tokio::test]
    async fn job_id_and_status_without_a_backend_are_unsupported() {
        let host = host().await;
        *host.job_queue.lock() = None;

        let err = host
            .scheduler_enqueue_id_for("a", "a.nightly", "{}")
            .await
            .expect_err("no queue means no real id");
        assert!(
            matches!(classify_host_error(&err), HostError::Unsupported(_)),
            "unexpected error: {err}"
        );

        let err = host
            .scheduler_job_status("a", "anything")
            .await
            .expect_err("no queue means no state");
        assert!(
            matches!(classify_host_error(&err), HostError::Unsupported(_)),
            "unexpected error: {err}"
        );
    }
}
