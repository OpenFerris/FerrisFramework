//! Document-event hooks that make the integration DocTypes act on the world.
//!
//! [`install`] registers one tagged hook per (doctype, point) for every DocType
//! in the schema registry — re-registering with the same tag replaces the login
//! previous entry, so calling it again after a plugin registers new DocTypes
//! covers them without stacking duplicates (that is exactly what the dev server
//! does on hot reload).
//!
//! # Event mapping
//!
//! | HookPoint | Webhooks | Automation | Also |
//! |---|---|---|---|
//! | `AfterInsert` | `after_insert` | `after_insert` | assignment |
//! | `OnUpdate` | `on_update` | `on_update` | milestone tracking |
//! | `OnSubmit` | `on_submit` | `on_submit` | |
//! | `OnCancel` | `on_cancel` | `on_cancel` | |
//! | `OnTrash` | `on_trash` | — | |
//!
//! Push delivery is *not* a hook: the engine re-persists the triggering
//! document after every hook batch, so a hook cannot record `Sent`/`Failed` on
//! its own DocType (see [`push`]). Delivery is sweep-driven
//! ([`push::deliver_pending`], also exposed as a job) instead.
//!
//! The engine fires `OnUpdate` for fresh inserts as well (mirroring Frappe,
//! where `on_update` runs for new documents), so a row configured for both
//! events sees exactly the two calls it would in Frappe.
//!
//! # Failure policy
//!
//! The hooks are best-effort by design: a slow webhook or a failed condition
//! must not strand the document write that triggered it. Every step is wrapped
//! so its error is logged (and, where the DocType records it — the automation
//! trigger queue, the push row — persisted as a `Failed` state) while the save
//! proceeds. A per-task depth guard stops pathological recursion (flow A
//! notifies a document whose automation notifies again) from hanging the
//! runtime without treating concurrent writes as recursion.

use std::cell::Cell;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ferris_core::Result;
use ferris_core::hooks::{DocumentHook, HookContext, HookFn, HookPoint, HookRegistry};
use ferris_db::{Stmt, sql::Ident};
use ferris_schema::list_doctypes;

use super::assignment;
use super::automation;
use super::milestone;
use super::names::events;
use super::state::IntegrationsContext;
use super::webhook;

/// Tag under which every hook this crate installs is registered. Re-installing
/// replaces, never stacks.
const TAG: &str = "ferris-integrations";

// Per-task re-entrancy guard: integration work that itself writes documents
// must not feed the same hooks forever.
//
// The depth used to be a process-wide atomic. That conflated concurrency with
// recursion: a burst of unrelated writes (the observability layer records one
// `Path Log`/`API Request Log` row per request) pushed the counter over the
// limit and made the guard skip perfectly valid work. A task-local counter
// follows the actual causal chain, because a nested write is awaited inline by
// the same task.
tokio::task_local! {
    static RUN_DEPTH: Cell<usize>;
}
const MAX_DEPTH: usize = 1;

/// Framework log documents must not fan out into integrations.
///
/// The observability layer writes one row per request. Each write emits both
/// `AfterInsert` and `OnUpdate`, so registering the integration hooks for these
/// doctypes would run the webhook/automation lookups once per log row — and,
/// before the guard was made task-local, emit a warning per row under load.
/// Integrations are for application documents, not for the framework's own
/// request log.
const OBSERVABILITY_DOCTYPES: &[&str] = &[
    "Path Log",
    "API Request Log",
    "View Log",
    "Error Log",
    // One row per committed write: registering the integration hooks for it
    // would run the webhook/automation lookups once per audited write.
    "Audit Event",
    // Integration output must not re-enter the integration hooks: a
    // Notification written by an automation flow would otherwise schedule the
    // same flow again (and each nested write copies a large async state
    // machine onto the test's 2 MiB stack).
    crate::runtime::names::NOTIFICATION,
    crate::runtime::names::AUTOMATION_TRIGGER_QUEUE,
    crate::runtime::names::PUSH_NOTIFICATION,
];

/// How long "this `(doctype, point)` has no integration configuration" is
/// trusted before the probes run again.
///
/// The probe exists because the four configuration lookups (webhook,
/// automation, assignment, milestone) used to run on **every** document write,
/// each one an engine list (a `SELECT` plus a `COUNT`) even on an install that
/// never configured an integration. A write to a configured doctype still runs
/// the real lookups; only the provably empty answer is cached. A configuration
/// row created while an entry is warm is therefore seen by the next write after
/// at most this delay, which is the documented cost of the short cut.
const NO_CONFIG_TTL: Duration = Duration::from_secs(30);

/// `(database id, doctype, point)` → when the empty answer was probed.
type NoConfigKey = (u64, String, &'static str);

fn no_config_cache() -> &'static Mutex<HashMap<NoConfigKey, Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<NoConfigKey, Instant>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether `key` has a fresh "nothing configured" answer.
fn cached_no_config(key: &NoConfigKey) -> bool {
    let mut cache = no_config_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match cache.get(key) {
        Some(at) if at.elapsed() < NO_CONFIG_TTL => true,
        Some(_) => {
            cache.remove(key);
            false
        }
        None => false,
    }
}

/// Remember that `key` had nothing configured at `Instant::now()`.
fn remember_no_config(key: NoConfigKey) {
    let mut cache = no_config_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // Doctype/point pairs are bounded by the registry, but a hot reload can
    // register new names; dropping expired entries keeps the map from growing
    // across those reloads.
    cache.retain(|_, at| at.elapsed() < NO_CONFIG_TTL);
    cache.insert(key, Instant::now());
}

/// Drop the negative cache.
///
/// A write to an integration configuration DocType changes the answer the cache
/// holds, so [`run_point`] calls this as soon as it observes one. It is also the
/// test hook that lets a test observe a new row immediately instead of waiting
/// for [`NO_CONFIG_TTL`].
pub(super) fn clear_no_config_cache() {
    no_config_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
}

/// Whether `doctype` holds rows that [`has_integration_config`] probes.
///
/// A create/update/delete on one of these DocTypes invalidates the cached
/// "nothing configured" answer; the TTL alone would delay a newly configured
/// webhook, automation, assignment or milestone by up to 30 seconds.
fn is_integration_config(doctype: &str) -> bool {
    matches!(
        doctype,
        crate::runtime::names::WEBHOOK
            | crate::runtime::names::AUTOMATION_FLOW
            | crate::runtime::names::ASSIGNMENT_RULE
            | crate::runtime::names::MILESTONE
    )
}

/// Install the document-event hooks for every registered DocType.
///
/// Call after the full DocType catalog is registered (framework + plugins).
/// Idempotent: the `ferris-integrations` tag makes a second call replace the
/// first, and re-running after new DocTypes are registered covers them.
pub fn install(state: IntegrationsContext) {
    let state = Arc::new(state);
    let doctypes = list_doctypes();
    let total = doctypes.len();
    let doctypes: Vec<String> = doctypes
        .into_iter()
        .filter(|doctype| !OBSERVABILITY_DOCTYPES.contains(&doctype.as_str()))
        .collect();
    tracing::info!(
        count = doctypes.len(),
        skipped = total.saturating_sub(doctypes.len()),
        "installing integration document hooks"
    );
    for doctype in doctypes {
        for point in POINTS {
            let function = document_event_hook(state.clone(), point);
            HookRegistry::replace_global(TAG, doctype.clone(), point, function, 0, None);
        }
    }
}

/// The points the integrations react to (one hook each, dispatched by point).
const POINTS: [HookPoint; 5] = [
    HookPoint::AfterInsert,
    HookPoint::OnUpdate,
    HookPoint::OnSubmit,
    HookPoint::OnCancel,
    HookPoint::OnTrash,
];

/// The `Webhook`/`Automation Flow` event a point dispatches, if any.
const fn point_event(point: HookPoint) -> Option<&'static str> {
    Some(match point {
        HookPoint::AfterInsert => events::AFTER_INSERT,
        HookPoint::OnUpdate => events::ON_UPDATE,
        HookPoint::OnSubmit => events::ON_SUBMIT,
        HookPoint::OnCancel => events::ON_CANCEL,
        HookPoint::OnTrash => events::ON_TRASH,
        _ => return None,
    })
}

/// Whether at least one integration row exists for `(doctype, point)`.
///
/// Cached briefly when the answer is "no", so the common install (no webhook,
/// automation, assignment or milestone at all) pays one cheap probe per
/// doctype/point per [`NO_CONFIG_TTL`] instead of four engine lists per write.
/// A positive answer is never cached: the real steps run and apply their own
/// enabled/condition filters.
async fn has_integration_config(
    state: &IntegrationsContext,
    doctype: &str,
    point: HookPoint,
) -> bool {
    let Some(event) = point_event(point) else {
        return false;
    };
    let key = (state.db.id(), doctype.to_string(), point.as_str());
    if cached_no_config(&key) {
        return false;
    }
    let configured = match point {
        HookPoint::AfterInsert => {
            webhook_configured(state, doctype, event).await
                || automation_configured(state, doctype, event).await
                || has_config_row(
                    state,
                    crate::runtime::names::ASSIGNMENT_RULE,
                    &[("document_type", doctype)],
                )
                .await
        }
        HookPoint::OnUpdate => {
            webhook_configured(state, doctype, event).await
                || automation_configured(state, doctype, event).await
                // A milestone is looked up by document name, but any milestone
                // on this doctype means the step must run: probing only the
                // doctype keeps the negative answer safe for every document.
                || has_config_row(
                    state,
                    crate::runtime::names::MILESTONE,
                    &[("document_type", doctype)],
                )
                .await
        }
        HookPoint::OnSubmit | HookPoint::OnCancel => {
            webhook_configured(state, doctype, event).await
                || automation_configured(state, doctype, event).await
        }
        // `Webhook` is the only configuration for a trash event today.
        HookPoint::OnTrash => webhook_configured(state, doctype, event).await,
        _ => false,
    };
    if configured {
        return true;
    }
    remember_no_config(key);
    false
}

/// A `Webhook` row for `(doctype, event)` exists.
///
/// The probe deliberately ignores `[features] webhooks`: a cached "nothing
/// configured" answer must not depend on the feature switch, or turning the
/// switch back on would leave the hook skipping the row for the TTL.
async fn webhook_configured(state: &IntegrationsContext, doctype: &str, event: &str) -> bool {
    has_config_row(
        state,
        crate::runtime::names::WEBHOOK,
        &[("webhook_doctype", doctype), ("webhook_docevent", event)],
    )
    .await
}

/// An `Automation Flow` row for `(doctype, event)` exists.
async fn automation_configured(state: &IntegrationsContext, doctype: &str, event: &str) -> bool {
    has_config_row(
        state,
        crate::runtime::names::AUTOMATION_FLOW,
        &[("document_type", doctype), ("event", event)],
    )
    .await
}

/// Whether `config_doctype` has a row matching every `(field, value)` pair.
///
/// A missing table means nothing has been configured yet. Any other error is
/// reported as `true` ("assume configured"): the real step then runs and logs
/// the database error instead of a transient failure silently disabling an
/// integration for the TTL window.
async fn has_config_row(
    state: &IntegrationsContext,
    config_doctype: &str,
    filters: &[(&str, &str)],
) -> bool {
    let Ok(table) = ferris_schema::migration::document_table(config_doctype) else {
        return true;
    };
    match state.db.table_exists(&table).await {
        Ok(false) => return false,
        Ok(true) => {}
        Err(_) => return true,
    }
    let dialect = state.db.dialect();
    let Ok(table) = Ident::new(&table) else {
        return true;
    };
    let mut clauses = Vec::with_capacity(filters.len());
    let mut params = Vec::with_capacity(filters.len());
    for (field, value) in filters {
        let Ok(column) = Ident::new(field) else {
            return true;
        };
        clauses.push(format!("{} = ?", column.quote(dialect)));
        params.push(ferris_core::Value::string(*value));
    }
    let sql = format!(
        "SELECT 1 AS present FROM {} WHERE {} LIMIT 1",
        table.quote(dialect),
        clauses.join(" AND ")
    );
    match state.db.fetch_optional(&Stmt::new(sql, params)).await {
        Ok(row) => row.is_some(),
        Err(_) => true,
    }
}

fn document_event_hook(state: Arc<IntegrationsContext>, point: HookPoint) -> HookFn {
    Box::new(move |_ctx: &mut HookContext, doc: &mut dyn DocumentHook| {
        let state = state.clone();
        let doctype = doc.doctype().to_string();
        let docname = doc.name().to_string();
        let fields = doc.get_fields().clone();
        Box::pin(async move {
            // The hook future is already boxed at the trait boundary; box this
            // inner chain too so the task-local wrapper does not inline the
            // whole `run_point` state machine into every hook call site.
            Box::pin(with_run_depth(&doctype, &docname, async {
                run_point(&state, &doctype, &docname, &fields, point).await
            }))
            .await
        })
    })
}

/// Run `future` under the task's integration chain depth.
///
/// The first hook of a chain installs the task-local scope; nested hooks,
/// awaited by that same task, reuse it. A spawned task starts a new chain, which
/// is correct: it cannot re-enter the save that spawned it synchronously.
async fn with_run_depth<F>(doctype: &str, docname: &str, future: F) -> Result<()>
where
    F: Future<Output = Result<()>>,
{
    if RUN_DEPTH.try_with(|_| ()).is_ok() {
        return run_guarded(doctype, docname, future).await;
    }
    RUN_DEPTH
        .scope(Cell::new(0), run_guarded(doctype, docname, future))
        .await
}

async fn run_guarded<F>(doctype: &str, docname: &str, future: F) -> Result<()>
where
    F: Future<Output = Result<()>>,
{
    let depth = RUN_DEPTH.with(|cell| {
        let depth = cell.get();
        cell.set(depth.saturating_add(1));
        depth
    });
    if depth >= MAX_DEPTH {
        RUN_DEPTH.with(|cell| cell.set(depth));
        tracing::warn!(
            doctype,
            docname,
            "integration hook depth guard tripped; skipped"
        );
        return Ok(());
    }
    let result = future.await;
    RUN_DEPTH.with(|cell| cell.set(depth));
    result
}

async fn run_point(
    state: &IntegrationsContext,
    doctype: &str,
    docname: &str,
    fields: &std::collections::HashMap<String, ferris_core::Value>,
    point: HookPoint,
) -> Result<()> {
    let Some(event) = point_event(point) else {
        return Ok(());
    };

    // A configuration write changes what the negative cache would answer; drop
    // it so the next document event sees the new row without waiting out the
    // TTL. The hook fires after the row is committed, so the probe that follows
    // reads the new state.
    if is_integration_config(doctype) {
        clear_no_config_cache();
    }

    // Nothing is configured for this doctype/point: skip the four lookups (the
    // negative answer is cached for [`NO_CONFIG_TTL`]).
    if !has_integration_config(state, doctype, point).await {
        return Ok(());
    }

    // `webhooks = false` removes only this step: automation, assignment,
    // milestones and push delivery are separate flags/hooks and keep running.
    if state.features.webhooks {
        best_effort(
            "webhook",
            doctype,
            docname,
            webhook::run_for_event(state, doctype, event, docname, fields),
        )
        .await;
    }

    // `Automation Flow` models no trash event; keep the filter honest.
    if point != HookPoint::OnTrash {
        best_effort(
            "automation",
            doctype,
            docname,
            automation::evaluate(state, doctype, event, docname, fields),
        )
        .await;
    }

    match point {
        HookPoint::AfterInsert => {
            best_effort(
                "assignment",
                doctype,
                docname,
                assignment::apply_for_insert(state, doctype, docname, fields),
            )
            .await;
        }
        HookPoint::OnUpdate => {
            // Marking a milestone achieved writes the Milestone row, whose own
            // OnUpdate would otherwise look itself up and re-enter the check
            // (post-commit hooks exposed the loop). Tracking is about the
            // tracked document; the milestone table never tracks itself.
            if doctype != crate::runtime::names::MILESTONE {
                best_effort(
                    "milestone",
                    doctype,
                    docname,
                    milestone::check(state, doctype, docname, fields),
                )
                .await;
            }
        }
        // OnSubmit/OnCancel/OnTrash stage no integration side effect today.
        _ => {}
    }
    Ok(())
}

/// Run a hook step and log instead of propagating: a hook is never allowed to
/// fail the document operation that triggered it.
async fn best_effort<F, T>(label: &str, doctype: &str, docname: &str, fut: F)
where
    F: Future<Output = Result<T>>,
{
    if let Err(e) = fut.await {
        tracing::warn!(label, doctype, docname, error = %e, "integration hook step failed");
    }
}

#[cfg(test)]
mod tests {
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::{MAX_DEPTH, with_run_depth};

    /// Concurrent writes are not recursion. The old process-wide counter made
    /// a burst of log rows skip valid work once eight of them overlapped.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_chains_do_not_share_a_depth_budget() {
        const TASKS: usize = MAX_DEPTH + 4;
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::with_capacity(TASKS);
        for _ in 0..TASKS {
            let running = Arc::clone(&running);
            let peak = Arc::clone(&peak);
            handles.push(tokio::spawn(async move {
                with_run_depth("Probe", "one", async move {
                    let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(now, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    running.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
                .expect("the chain stays under the guard");
            }));
        }
        for handle in handles {
            handle.await.expect("task joins");
        }
        assert_eq!(
            peak.load(Ordering::SeqCst),
            TASKS,
            "each task must get its own depth"
        );
    }

    fn recurse(
        level: usize,
        seen: Arc<AtomicUsize>,
    ) -> Pin<Box<dyn Future<Output = super::Result<()>> + Send>> {
        Box::pin(async move {
            with_run_depth("Probe", "one", async move {
                seen.fetch_add(1, Ordering::SeqCst);
                if level + 1 < MAX_DEPTH + 4 {
                    recurse(level + 1, Arc::clone(&seen)).await?;
                }
                Ok(())
            })
            .await
        })
    }

    /// The guard still stops a real chain: a nested write is awaited inline by
    /// the same task, so its depth is visible, unlike a concurrent write.
    #[tokio::test]
    async fn nested_chains_still_stop_at_the_limit() {
        let seen = Arc::new(AtomicUsize::new(0));
        recurse(0, Arc::clone(&seen))
            .await
            .expect("the guard swallows the over-depth step");
        assert_eq!(seen.load(Ordering::SeqCst), MAX_DEPTH);
    }

    /// A doctype/point with no webhook, automation, assignment or milestone is
    /// remembered as empty, so the next write does not repeat the four lookups.
    /// The answer is short-lived: invalidating it (or the TTL expiring) makes a
    /// new row visible again.
    #[tokio::test]
    async fn an_unconfigured_doctype_skips_the_lookups_until_the_entry_is_invalidated() {
        use crate::runtime::names::{GOOGLE_CONTACTS, WEBHOOK};
        use crate::runtime::store;
        use crate::runtime::testing::{exclusive, test_context};
        use ferris_core::Value;
        use ferris_core::hooks::HookPoint;
        use serde_json::json;

        let _guard = exclusive().await;
        let ctx = test_context().await;
        super::clear_no_config_cache();

        let key = (
            ctx.db.id(),
            GOOGLE_CONTACTS.to_string(),
            HookPoint::AfterInsert.as_str(),
        );
        assert!(!super::cached_no_config(&key));
        assert!(
            !super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await,
            "a fresh context has no integration configuration"
        );
        assert!(super::cached_no_config(&key), "the empty answer is cached");

        store::create(
            &ctx,
            WEBHOOK,
            Value::from_json(json!({
                "webhook_doctype": GOOGLE_CONTACTS,
                "webhook_docevent": "after_insert",
                "request_url": "https://example.test/hook",
                "request_method": "POST",
                "enabled": true,
            })),
        )
        .await
        .expect("webhook row");

        // Whether the create above ran through an installed hook (and therefore
        // already invalidated the cache) depends on test order; force the warm
        // entry so the cache behaviour is asserted deterministically.
        super::remember_no_config(key.clone());
        assert!(
            !super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await,
            "the negative answer is served until it is invalidated"
        );

        super::clear_no_config_cache();
        assert!(!super::cached_no_config(&key));
        assert!(
            super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await,
            "once the entry is gone the configured row is visible"
        );
    }

    /// A write to an integration configuration DocType drops the negative
    /// cache, so a webhook/automation/assignment/milestone created while an
    /// empty answer is warm takes effect on the next document event instead of
    /// after [`NO_CONFIG_TTL`].
    #[tokio::test]
    async fn a_config_write_invalidates_the_negative_cache() {
        use crate::runtime::names::{GOOGLE_CONTACTS, WEBHOOK};
        use crate::runtime::store;
        use crate::runtime::testing::{exclusive, test_context};
        use ferris_core::Value;
        use ferris_core::hooks::HookPoint;
        use serde_json::json;

        let _guard = exclusive().await;
        let ctx = test_context().await;
        super::clear_no_config_cache();

        let key = (
            ctx.db.id(),
            GOOGLE_CONTACTS.to_string(),
            HookPoint::AfterInsert.as_str(),
        );
        assert!(
            !super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await
        );
        assert!(super::cached_no_config(&key));

        super::install(ctx.clone());
        store::create(
            &ctx,
            WEBHOOK,
            Value::from_json(json!({
                "webhook_doctype": GOOGLE_CONTACTS,
                "webhook_docevent": "after_insert",
                "request_url": "https://example.test/hook",
                "request_method": "POST",
                "enabled": true,
            })),
        )
        .await
        .expect("webhook row");

        assert!(
            !super::cached_no_config(&key),
            "creating a webhook must invalidate the empty answer"
        );
        assert!(
            super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await,
            "the configured row is visible immediately"
        );
    }

    /// `[features] webhooks = false` removes only the webhook dispatch: the
    /// hook stays installed for automation/assignment/milestone, but a
    /// matching `Webhook` row must not reach the endpoint.
    #[tokio::test]
    async fn webhooks_false_skips_dispatch_and_reinstall_enables_it() {
        use crate::runtime::names::{GOOGLE_CONTACTS, WEBHOOK};
        use crate::runtime::state::IntegrationsContext;
        use crate::runtime::store;
        use crate::runtime::testing::{TestServer, exclusive, test_context};
        use ferris_core::{FeatureFlags, Value};
        use serde_json::json;

        async fn contact(ctx: &IntegrationsContext, email: &str) {
            store::create(
                ctx,
                GOOGLE_CONTACTS,
                Value::from_json(json!({ "contact_name": "Ada", "email": email })),
            )
            .await
            .expect("contact created");
        }

        let _guard = exclusive().await;
        let server = TestServer::start(200, "{}");
        let ctx = test_context().await;

        let disabled = ctx.clone().with_features(FeatureFlags {
            webhooks: false,
            ..Default::default()
        });
        super::install(disabled);

        store::create(
            &ctx,
            WEBHOOK,
            Value::from_json(json!({
                "webhook_doctype": GOOGLE_CONTACTS,
                "webhook_docevent": "after_insert",
                "request_url": format!("{}/hook", server.url),
                "request_method": "POST",
                "request_body": r#"{"email": "{{ doc.email }}"}"#,
                "webhook_secret": "whsec",
                "enabled": true,
            })),
        )
        .await
        .expect("webhook row");

        contact(&ctx, "ada@example.com").await;
        assert!(
            server.received().is_empty(),
            "webhooks=false must not dispatch"
        );

        // Re-installing replaces the tagged hooks; the same row now dispatches.
        super::install(ctx.clone());
        contact(&ctx, "grace@example.com").await;
        assert_eq!(
            server.received().len(),
            1,
            "webhooks=true dispatches the matching row"
        );
    }
}
