//! State-driven observability: periodic snapshots and store mirrors.
//!
//! Each mirror is gated by the feature of the store it reads: `jobs` for the
//! queue/worker rows, `scheduler` for the cron rows and `report` for the
//! prepared-report rows. The snapshots that need no optional store (version,
//! health, storage usage) always run, so even an `api`-only process writes the
//! rows its own health page needs.

use ferris_core::Value;
use ferris_db::{Db, Dialect, Stmt};
#[cfg(feature = "jobs")]
use ferris_document::chrono::DateTime;
use ferris_document::chrono::Utc;
use ferris_document::engine::{DocumentEngine, ListQuery};
#[cfg(feature = "jobs")]
use ferris_jobs::{JobQueue, JobStatus};
#[cfg(feature = "report")]
#[cfg(feature = "scheduler")]
use ferris_scheduler::Scheduler;
use std::sync::RwLock;
use std::time::{Duration, Instant};
use tokio::task::JoinHandle;
use tracing::warn;

use super::{Mirrors, SNAPSHOT_INTERVAL, Sources, system_ctx, write_doc};
#[cfg(any(feature = "jobs", feature = "scheduler", feature = "report"))]
use super::{upsert, write_row};

/// Spawn the state-driven snapshot task.
///
/// The first tick fires immediately, which is what writes the `App Version` row and
/// the boot health/storage snapshot. The task owns its mirror bookkeeping: a
/// logical key (job id, worker, schedule id…) maps to the document name the
/// engine minted, so later ticks update instead of inserting duplicates.
#[must_use]
pub fn spawn(pool: Db, sources: Sources) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut mirrors = Mirrors::default();
        let mut ticker = tokio::time::interval(SNAPSHOT_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            if let Err(error) = snapshot_once(&pool, &sources, &mut mirrors).await {
                warn!(%error, "system observability snapshot failed");
            }
        }
    })
}

async fn snapshot_once(
    pool: &Db,
    sources: &Sources,
    mirrors: &mut Mirrors,
) -> ferris_core::Result<()> {
    let _ = sources;
    write_version_once(pool, mirrors).await?;

    #[cfg(feature = "jobs")]
    if let Some(queue) = sources.queue.as_deref() {
        write_rq_jobs(queue, pool, mirrors).await;
        write_rq_workers(queue, pool, mirrors).await;
    }
    #[cfg(feature = "scheduler")]
    if let Some(scheduler) = sources.scheduler.as_deref() {
        write_schedules(scheduler, pool, mirrors).await;
    }
    Ok(())
}

/// Insert the running version once per version string.
async fn write_version_once(pool: &Db, mirrors: &mut Mirrors) -> ferris_core::Result<()> {
    let version = env!("CARGO_PKG_VERSION");
    if mirrors
        .names
        .contains_key(&format!("App Version:{version}"))
    {
        return Ok(());
    }
    let mut query = ListQuery {
        limit: Some(1),
        ..Default::default()
    };
    query
        .filters
        .insert("version".to_string(), Value::from(version));
    let ctx = system_ctx("App Version");
    let engine = DocumentEngine::new(pool.clone());
    let (rows, _) = engine.list(&ctx, &query).await?;
    if !rows.is_empty() {
        mirrors
            .names
            .insert(format!("App Version:{version}"), String::new());
        return Ok(());
    }
    let commit = option_env!("FERRIS_BUILD_COMMIT").unwrap_or("unknown");
    let name = write_doc(
        pool,
        "App Version",
        serde_json::json!({
            "version": version,
            "released_on": Utc::now().date_naive().to_string(),
            "commit": commit,
            "notes": "row written at boot by the System observability producer",
        }),
    )
    .await?;
    mirrors.names.insert(format!("App Version:{version}"), name);
    Ok(())
}

/// The live health probe `GET /api/system/health` serves.
///
/// The probe is intentionally cheap: if the pool cannot answer `SELECT 1`, the
/// process is Down for every practical purpose. It is computed on demand
/// instead of persisted every five minutes: the old `System Health Report`
/// row-per-tick was write-only and grew without retention.
pub(crate) async fn health_snapshot(pool: &Db) -> serde_json::Value {
    let database = pool
        .fetch_optional(&Stmt::new("SELECT 1", vec![]))
        .await
        .is_ok();
    serde_json::json!({
        "status": if database { "Healthy" } else { "Down" },
        "database": if database { "ok" } else { "unreachable" },
        "version": env!("CARGO_PKG_VERSION"),
        "checked_at": Utc::now().to_rfc3339(),
    })
}

/// The live per-table rows and sizes `GET /api/system/storage` serves.
///
/// The SQLite path runs `COUNT(*)` plus a `dbstat` scan per table; the Postgres
/// and MySQL paths read a statistics view. None of it changes quickly enough to
/// justify paying it on every page load, so a computed snapshot is served for
/// [`STORAGE_CACHE_TTL`] before the tables are measured again.
pub(crate) async fn storage_snapshot(pool: &Db) -> ferris_core::Result<Vec<TableUsage>> {
    let db_id = pool.id();
    if let Some(cached) = cached_table_usage(db_id) {
        return Ok(cached);
    }
    let usage = table_usage(pool).await?;
    remember_table_usage(db_id, &usage);
    Ok(usage)
}

#[derive(Debug, Clone)]
pub(crate) struct TableUsage {
    pub name: String,
    pub rows: i64,
    pub size_mb: f64,
}

/// How long a computed storage snapshot is served.
const STORAGE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Last computed snapshot per database: `(db id, computed at, payload)`.
///
/// Keyed by [`Db::id`] so a process that opens more than one pool (the tests,
/// a multi-site host) never serves one database's table sizes for another.
fn storage_cache() -> &'static RwLock<Option<(u64, Instant, Vec<TableUsage>)>> {
    static CACHE: std::sync::OnceLock<RwLock<Option<(u64, Instant, Vec<TableUsage>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(None))
}

fn cached_table_usage(db_id: u64) -> Option<Vec<TableUsage>> {
    let cache = storage_cache()
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.as_ref().and_then(|(cached_id, at, usage)| {
        (*cached_id == db_id && at.elapsed() < STORAGE_CACHE_TTL).then(|| usage.clone())
    })
}

fn remember_table_usage(db_id: u64, usage: &[TableUsage]) {
    let mut cache = storage_cache()
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *cache = Some((db_id, Instant::now(), usage.to_vec()));
}

async fn table_usage(pool: &Db) -> ferris_core::Result<Vec<TableUsage>> {
    match pool.dialect() {
        Dialect::Postgres => {
            let rows = pool
                .fetch_all(&Stmt::new(
                    "SELECT relname AS table_name, n_live_tup AS rows, \
                     pg_total_relation_size(relid)::double precision / 1048576.0 AS size_mb \
                     FROM pg_stat_user_tables ORDER BY relname",
                    vec![],
                ))
                .await?;
            Ok(rows
                .iter()
                .map(|row| TableUsage {
                    name: row.str("table_name").unwrap_or_default(),
                    rows: row.i64("rows").unwrap_or(0),
                    size_mb: row.opt_f64("size_mb").unwrap_or(0.0),
                })
                .collect())
        }
        Dialect::MySQL => {
            let rows = pool
                .fetch_all(&Stmt::new(
                    "SELECT table_name AS table_name, table_rows AS rows, \
                     (data_length + index_length) / 1048576.0 AS size_mb \
                     FROM information_schema.tables \
                     WHERE table_schema = DATABASE() ORDER BY table_name",
                    vec![],
                ))
                .await?;
            Ok(rows
                .iter()
                .map(|row| TableUsage {
                    name: row.str("table_name").unwrap_or_default(),
                    rows: row.i64("rows").unwrap_or(0),
                    size_mb: row.opt_f64("size_mb").unwrap_or(0.0),
                })
                .collect())
        }
        Dialect::SQLite => {
            let tables = pool
                .fetch_all(&Stmt::new(
                    "SELECT name FROM sqlite_master \
                     WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                    vec![],
                ))
                .await?;
            let mut usage = Vec::with_capacity(tables.len());
            for row in &tables {
                let Ok(name) = row.str("name") else {
                    continue;
                };
                // Table names come from the database catalog, not from a
                // request; they still cannot be bound as identifiers, so they
                // go through ferris-db's quoting helper.
                let quoted = ferris_db::sql::Ident::new(&name)
                    .map_or_else(|_| "\"\"".to_string(), |ident| ident.quote(Dialect::SQLite));
                let count = pool
                    .fetch_optional(&Stmt::new(
                        format!("SELECT COUNT(*) AS rows FROM {quoted}"),
                        vec![],
                    ))
                    .await
                    .ok()
                    .flatten()
                    .and_then(|row| row.i64("rows").ok())
                    .unwrap_or(0);
                let bytes = pool
                    .fetch_optional(&Stmt::new(
                        "SELECT COALESCE(SUM(pgsize), 0) AS bytes FROM dbstat WHERE name = ?",
                        vec![Value::from(name.as_str())],
                    ))
                    .await
                    .ok()
                    .flatten()
                    .and_then(|row| row.i64("bytes").ok())
                    .unwrap_or(0);
                usage.push(TableUsage {
                    name,
                    rows: count,
                    // `bytes` is a page count times page size; the fractional
                    // megabytes are what the report shows, and the loss of
                    // precision is far below a page.
                    #[allow(clippy::cast_precision_loss)]
                    size_mb: bytes as f64 / 1_048_576.0,
                });
            }
            Ok(usage)
        }
    }
}

/// Mirror the queue's durable job rows onto `RQ Job`.
#[cfg(feature = "jobs")]
async fn write_rq_jobs(queue: &JobQueue, pool: &Db, mirrors: &mut Mirrors) {
    match queue.list_jobs(None, None, 200).await {
        Ok(jobs) => {
            let keep: Vec<String> = jobs.iter().map(|job| job.id.clone()).collect();
            for job in jobs {
                let status = match job.status {
                    JobStatus::Pending | JobStatus::Queued | JobStatus::Retrying => "Queued",
                    JobStatus::Running => "Started",
                    JobStatus::Success => "Finished",
                    JobStatus::Failed | JobStatus::Cancelled | JobStatus::DeadLetter => "Failed",
                };
                let completed = job
                    .result
                    .as_ref()
                    .map(|result| result.completed_at.to_rfc3339());
                let error = job.result.as_ref().and_then(|result| result.error.clone());
                upsert(
                    pool,
                    mirrors,
                    format!("RQ Job:{}", job.id),
                    "RQ Job",
                    serde_json::json!({
                        "name": job.id.as_str(),
                        "job_id": job.id,
                        "queue": job.queue,
                        "status": status,
                        "started_at": job.started_at.map(|at| at.to_rfc3339()),
                        "ended_at": completed,
                        "result": job.result.as_ref().and_then(|r| r.output.clone()),
                        "exc_info": error,
                    }),
                )
                .await;
            }
            prune_stale_rq_jobs(pool, &keep).await;
        }
        Err(error) => tracing::debug!(%error, "job list failed"),
    }
}

/// Delete `RQ Job` rows the queue no longer mirrors.
///
/// `write_rq_jobs` only reads the newest 200 durable jobs, but the mirror rows
/// were never removed: a finished job left the queue and its `RQ Job` document
/// stayed forever. The legacy random-name rows (before the stable `name =
/// job_id`) also duplicated the same job after every restart. Keep the current
/// window and the non-terminal jobs; delete the rest.
#[cfg(feature = "jobs")]
async fn prune_stale_rq_jobs(pool: &Db, keep: &[String]) {
    if keep.is_empty() {
        // An empty page is more likely a transient read than an empty queue;
        // do not wipe the whole mirror on it. Legacy rows still go through the
        // next successful snapshot.
        return;
    }
    let Ok(table) = ferris_schema::migration::document_table("RQ Job") else {
        return;
    };
    match pool.table_exists(&table).await {
        Ok(true) => {}
        Ok(false) | Err(_) => return,
    }
    let placeholders = std::iter::repeat_n("?", keep.len())
        .collect::<Vec<_>>()
        .join(", ");
    let mut params = vec![Value::from("Finished"), Value::from("Failed")];
    params.extend(keep.iter().map(|id| Value::from(id.as_str())));
    let stmt = Stmt::new(
        format!(
            "DELETE FROM {table} \
             WHERE name <> job_id \
                OR (status IN (?, ?) AND job_id NOT IN ({placeholders}))"
        ),
        params,
    );
    if let Err(error) = pool.execute(&stmt).await {
        tracing::debug!(%error, "stale RQ Job prune failed");
    }
}

/// A worker that has not heartbeated for this long is dead, not "Idle".
///
/// The worker sends a heartbeat every 10 s (`HEARTBEAT_INTERVAL_SECS`) and
/// orphan recovery already treats 30 s without one as a dead owner; 60 s gives
/// the mirror two full intervals of margin.
#[cfg(feature = "jobs")]
const WORKER_STALE_SECS: i64 = 60;

/// Mirror live worker heartbeats onto `RQ Worker`.
#[cfg(feature = "jobs")]
async fn write_rq_workers(queue: &JobQueue, pool: &Db, mirrors: &mut Mirrors) {
    // A `worker_id` is unique per run. Without this, every restart leaves the
    // previous run's row behind and the Desk shows it as a live worker forever.
    if let Err(error) = queue.prune_stale_workers(WORKER_STALE_SECS).await {
        tracing::debug!(%error, "stale worker prune failed");
    }
    match queue.list_live_workers(WORKER_STALE_SECS).await {
        Ok(workers) => {
            for worker in workers {
                let queue_name = worker.queues.first().cloned().unwrap_or_default();
                let status = if worker.status.eq_ignore_ascii_case("running") {
                    if worker.current_jobs > 0 {
                        "Busy"
                    } else {
                        "Idle"
                    }
                } else {
                    "Stopped"
                };
                upsert(
                    pool,
                    mirrors,
                    format!("RQ Worker:{}", worker.worker_id),
                    "RQ Worker",
                    serde_json::json!({
                        // Stable name: the mirror map is in memory and is lost
                        // on every restart, so without this the engine mints a
                        // new UUID and duplicates the worker row.
                        "name": worker.worker_id.as_str(),
                        "worker_name": worker.worker_id,
                        "queue": queue_name,
                        "status": status,
                        "last_heartbeat": DateTime::from_timestamp(worker.last_heartbeat, 0)
                            .map(|at| at.to_rfc3339()),
                    }),
                )
                .await;
            }
            prune_stale_rq_workers(pool, WORKER_STALE_SECS).await;
        }
        Err(error) => tracing::debug!(%error, "worker list failed"),
    }
}

/// Drop `RQ Worker` rows whose last heartbeat is older than the live window.
///
/// The mirror is a read model: a worker that stopped heartbeating is not
/// "Idle", it is gone. Deleting the stale row is what keeps the Desk's worker
/// list equal to the workers the process actually has.
#[cfg(feature = "jobs")]
async fn prune_stale_rq_workers(pool: &Db, stale_after_secs: i64) {
    let Ok(table) = ferris_schema::migration::document_table("RQ Worker") else {
        return;
    };
    match pool.table_exists(&table).await {
        Ok(true) => {}
        Ok(false) | Err(_) => return,
    }
    // The engine stores a `datetime` field as `YYYY-MM-DD HH:MM:SS` (the
    // canonical form it persists), not as RFC 3339. Comparing against
    // `to_rfc3339()` would put `T` where the stored value has a space and
    // delete every row, including the live ones.
    let cutoff = (Utc::now() - ferris_document::chrono::Duration::seconds(stale_after_secs.max(0)))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    let stmt = Stmt::new(
        format!(
            "DELETE FROM {table} \
             WHERE last_heartbeat IS NULL OR last_heartbeat < ? OR name <> worker_name"
        ),
        vec![Value::from(cutoff.as_str())],
    );
    if let Err(error) = pool.execute(&stmt).await {
        tracing::debug!(%error, "stale RQ Worker prune failed");
    }
}

/// Mirror scheduler definitions onto `Scheduled Job Type`, and a `Scheduled Job
/// Log` row whenever a schedule's `run_count` advances.
///
/// The scheduler keeps no execution history of its own, so the log records the
/// last run it reports (`last_run`, `last_error`) at the moment the count
/// changes. A run that starts and fails between two snapshots still surfaces
/// because both counters are visible on the next tick.
#[cfg(feature = "scheduler")]
async fn write_schedules(scheduler: &Scheduler, pool: &Db, mirrors: &mut Mirrors) {
    let listed = match scheduler.list_schedules().await {
        Ok(rows) => rows,
        Err(error) => {
            tracing::debug!(%error, "schedule list failed");
            return;
        }
    };
    for definition in listed {
        upsert(
            pool,
            mirrors,
            format!("Scheduled Job Type:{}", definition.id),
            "Scheduled Job Type",
            serde_json::json!({
                "name": definition.name.clone(),
                "cron_format": definition.config.cron_expression,
                "last_execution": definition.last_run.map(|at| at.to_rfc3339()),
                "next_execution": definition.next_run.map(|at| at.to_rfc3339()),
                "disabled": !definition.enabled,
                "stopped": false,
            }),
        )
        .await;

        let previous = mirrors
            .schedule_runs
            .get(&definition.id)
            .copied()
            .unwrap_or(0);
        if definition.run_count > previous && definition.last_run.is_some() {
            let status = if definition.last_error.is_some() {
                "Failed"
            } else {
                "Finished"
            };
            let at = definition.last_run.map(|at| at.to_rfc3339());
            write_row(
                pool,
                "Scheduled Job Log",
                serde_json::json!({
                    // The `Scheduled Job Type` document is created with
                    // `name = definition.name`, so the link stores the same
                    // value rather than the scheduler's internal id.
                    "job_type": definition.name,
                    "status": status,
                    "start_time": at,
                    "end_time": at,
                    "output": format!("run_count={}", definition.run_count),
                    "error": definition.last_error,
                }),
            )
            .await;
        }
        mirrors
            .schedule_runs
            .insert(definition.id, definition.run_count);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The per-table measurement is expensive; a second request inside the TTL
    /// serves the computed payload instead of counting and scanning again.
    #[tokio::test]
    async fn the_storage_snapshot_is_cached_between_requests() {
        let pool = ferris_db::memory_db().await.expect("in-memory db");
        pool.execute_script("CREATE TABLE storage_cache_probe (name TEXT)")
            .await
            .expect("probe table");
        pool.execute(&Stmt::new(
            "INSERT INTO storage_cache_probe (name) VALUES (?)",
            vec![Value::from("first")],
        ))
        .await
        .expect("first row");

        let first = storage_snapshot(&pool).await.expect("first snapshot");
        assert_eq!(
            first
                .iter()
                .find(|table| table.name == "storage_cache_probe")
                .map(|table| table.rows),
            Some(1),
            "the first request measures the table"
        );

        // A write after the snapshot is not visible until the TTL elapses.
        pool.execute(&Stmt::new(
            "INSERT INTO storage_cache_probe (name) VALUES (?)",
            vec![Value::from("second")],
        ))
        .await
        .expect("second row");
        let second = storage_snapshot(&pool).await.expect("cached snapshot");
        assert_eq!(
            second
                .iter()
                .find(|table| table.name == "storage_cache_probe")
                .map(|table| table.rows),
            Some(1),
            "the cached count is what the endpoint serves inside the TTL"
        );

        // Dropping the entry (what the TTL does) makes the next call re-measure.
        *storage_cache()
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        let third = storage_snapshot(&pool).await.expect("fresh snapshot");
        assert_eq!(
            third
                .iter()
                .find(|table| table.name == "storage_cache_probe")
                .map(|table| table.rows),
            Some(2),
            "after invalidation the new row is counted"
        );
    }
}

#[cfg(all(test, feature = "jobs"))]
mod worker_mirror_tests {
    use super::*;
    use crate::observability::{Mirrors, system_ctx};
    use ferris_core::Value;
    use ferris_db::memory_db;
    use ferris_document::chrono::Duration;
    use ferris_jobs::QueueConfig;

    #[tokio::test]
    async fn worker_mirror_reuses_the_worker_id_as_its_name() {
        crate::doctypes::register_doctypes();
        let db = memory_db().await.unwrap();
        let queue = JobQueue::new_db(QueueConfig::default(), db.clone());
        queue.init().await.unwrap();
        queue
            .heartbeat("worker-1", "running", &["default".to_string()], 0)
            .await
            .unwrap();

        // Two mirrors with an empty in-memory map model two server restarts.
        write_rq_workers(&queue, &db, &mut Mirrors::default()).await;
        write_rq_workers(&queue, &db, &mut Mirrors::default()).await;

        let engine = DocumentEngine::new(db);
        let (rows, total) = engine
            .list(&system_ctx("RQ Worker"), &ListQuery::default())
            .await
            .unwrap();
        assert_eq!(total, 1, "the restart reuses the stable document name");
        assert_eq!(
            rows[0].get("worker_name").and_then(Value::as_str),
            Some("worker-1")
        );
    }

    #[tokio::test]
    async fn stale_rq_worker_rows_are_removed() {
        crate::doctypes::register_doctypes();
        let db = memory_db().await.unwrap();
        let mut mirrors = Mirrors::default();
        for (name, worker_name, heartbeat) in [
            ("worker-live", "worker-live", Utc::now()),
            ("worker-dead", "worker-dead", Utc::now() - Duration::days(3)),
            // A row minted before the stable name existed: its `name` is a
            // random UUID, not the worker id.
            ("legacy-uuid", "worker-live", Utc::now()),
        ] {
            crate::observability::upsert(
                &db,
                &mut mirrors,
                format!("RQ Worker:{name}"),
                "RQ Worker",
                serde_json::json!({
                    "name": name,
                    "worker_name": worker_name,
                    "queue": "default",
                    "status": "Idle",
                    "last_heartbeat": heartbeat.to_rfc3339(),
                }),
            )
            .await;
        }

        prune_stale_rq_workers(&db, 60).await;

        let engine = DocumentEngine::new(db);
        let (rows, total) = engine
            .list(&system_ctx("RQ Worker"), &ListQuery::default())
            .await
            .unwrap();
        assert_eq!(total, 1, "only the live worker remains");
        assert_eq!(
            rows[0].get("worker_name").and_then(Value::as_str),
            Some("worker-live")
        );
    }
}

#[cfg(all(test, feature = "jobs"))]
mod job_mirror_tests {
    use super::*;
    use crate::observability::{Mirrors, system_ctx};
    use ferris_core::Value;
    use ferris_db::memory_db;
    use ferris_document::chrono::Duration;

    #[tokio::test]
    async fn old_finished_and_legacy_rq_jobs_are_pruned() {
        crate::doctypes::register_doctypes();
        let db = memory_db().await.unwrap();
        let mut mirrors = Mirrors::default();
        for (name, job_id, status, ended_at) in [
            ("job-keep", "job-keep", "Finished", Some(Utc::now())),
            (
                "job-old",
                "job-old",
                "Finished",
                Some(Utc::now() - Duration::days(3)),
            ),
            ("legacy-uuid", "job-legacy", "Finished", Some(Utc::now())),
            ("job-queued", "job-queued", "Queued", None),
        ] {
            crate::observability::upsert(
                &db,
                &mut mirrors,
                format!("RQ Job:{job_id}"),
                "RQ Job",
                serde_json::json!({
                    "name": name,
                    "job_id": job_id,
                    "queue": "default",
                    "status": status,
                    "ended_at": ended_at.map(|at| at.to_rfc3339()),
                }),
            )
            .await;
        }

        prune_stale_rq_jobs(&db, &["job-keep".to_string()]).await;

        let engine = DocumentEngine::new(db);
        let (rows, total) = engine
            .list(&system_ctx("RQ Job"), &ListQuery::default())
            .await
            .unwrap();
        assert_eq!(total, 2, "only the current and the queued job remain");
        let mut ids: Vec<&str> = rows
            .iter()
            .filter_map(|row| row.get("job_id").and_then(Value::as_str))
            .collect();
        ids.sort_unstable();
        assert_eq!(ids, vec!["job-keep", "job-queued"]);
    }
}
