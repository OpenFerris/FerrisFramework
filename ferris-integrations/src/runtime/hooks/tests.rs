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
    assert!(!super::has_integration_config(&ctx, GOOGLE_CONTACTS, HookPoint::AfterInsert).await);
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
