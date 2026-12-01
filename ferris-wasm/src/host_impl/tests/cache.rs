//! `platform::cache-*` behaviour through the real host.
//!
//! The store itself has the fine-grained clock tests in `host::cache`; these
//! tests prove the forwarding path `RealHostApi` → process-wide store and that
//! the validation failures reach `classify_host_error` as `validation-failed`.

use std::time::Duration;

use super::helpers::{memory_pool, test_host};
use crate::host::{HostError, classify_host_error};

const APP_A: &str = "cache-test-app-a";
const APP_B: &str = "cache-test-app-b";
const APP_LIMITS: &str = "cache-test-limits";
const APP_TTL: &str = "cache-test-ttl";

#[tokio::test]
async fn cache_round_trips_and_isolates_apps() {
    let host = test_host(memory_pool().await);
    host.cache_clear(APP_A).await.expect("clear a");
    host.cache_clear(APP_B).await.expect("clear b");

    assert_eq!(host.cache_get(APP_A, "missing").await.expect("get"), None);

    host.cache_set(APP_A, "k", "v1", None).await.expect("set a");
    assert_eq!(
        host.cache_get(APP_A, "k").await.expect("get").as_deref(),
        Some("v1")
    );
    assert_eq!(
        host.cache_get(APP_B, "k").await.expect("get"),
        None,
        "apps never share a key"
    );

    host.cache_set(APP_A, "k", "v2", None)
        .await
        .expect("replace");
    assert_eq!(
        host.cache_get(APP_A, "k").await.expect("get").as_deref(),
        Some("v2")
    );

    assert!(host.cache_delete(APP_A, "k").await.expect("delete"));
    assert!(!host.cache_delete(APP_A, "k").await.expect("delete again"));
    assert_eq!(host.cache_get(APP_A, "k").await.expect("get"), None);

    host.cache_set(APP_A, "one", "1", None)
        .await
        .expect("set one");
    host.cache_set(APP_A, "two", "2", None)
        .await
        .expect("set two");
    host.cache_set(APP_B, "keep", "b", None)
        .await
        .expect("set b");
    host.cache_clear(APP_A).await.expect("clear a");
    assert_eq!(host.cache_get(APP_A, "one").await.expect("get"), None);
    assert_eq!(host.cache_get(APP_A, "two").await.expect("get"), None);
    assert_eq!(
        host.cache_get(APP_B, "keep").await.expect("get").as_deref(),
        Some("b"),
        "clearing one app must not touch another app's entries"
    );

    host.cache_clear(APP_B).await.expect("clear b");
}

#[tokio::test]
async fn cache_rejects_invalid_input_as_validation_failed() {
    let host = test_host(memory_pool().await);
    host.cache_clear(APP_LIMITS).await.expect("clear");

    let oversized_key = "k".repeat(crate::host::cache::MAX_KEY_BYTES + 1);
    let oversized_value = "v".repeat(crate::host::cache::MAX_VALUE_BYTES + 1);
    let excessive_ttl = crate::host::cache::MAX_TTL_SECONDS + 1;

    for error in [
        host.cache_get(APP_LIMITS, "").await.expect_err("empty key"),
        host.cache_set(APP_LIMITS, "", "v", None)
            .await
            .expect_err("empty key"),
        host.cache_set(APP_LIMITS, &oversized_key, "v", None)
            .await
            .expect_err("oversized key"),
        host.cache_set(APP_LIMITS, "k", &oversized_value, None)
            .await
            .expect_err("oversized value"),
        host.cache_set(APP_LIMITS, "k", "v", Some(excessive_ttl))
            .await
            .expect_err("excessive TTL"),
        host.cache_delete(APP_LIMITS, "")
            .await
            .expect_err("empty key"),
    ] {
        assert!(
            matches!(classify_host_error(&error), HostError::ValidationFailed(_)),
            "expected validation-failed, got {error:?}"
        );
    }

    assert_eq!(
        host.cache_get(APP_LIMITS, "k").await.expect("get"),
        None,
        "a rejected write must leave no entry"
    );
    host.cache_clear(APP_LIMITS).await.expect("clear");
}

/// A one-second TTL is the smallest non-zero unit; the wait proves the real
/// host path (not just the store) expires. One second keeps the suite honest
/// without a clock injection at the trait boundary.
#[tokio::test]
async fn cache_ttl_expires_through_the_host() {
    let host = test_host(memory_pool().await);
    host.cache_clear(APP_TTL).await.expect("clear");

    host.cache_set(APP_TTL, "k", "v", Some(1))
        .await
        .expect("set");
    assert_eq!(
        host.cache_get(APP_TTL, "k")
            .await
            .expect("fresh")
            .as_deref(),
        Some("v")
    );

    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(host.cache_get(APP_TTL, "k").await.expect("expired"), None);
    host.cache_clear(APP_TTL).await.expect("clear");
}
