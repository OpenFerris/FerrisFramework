//! `platform::context` and `platform::log` behaviour at the real host.

use super::helpers::{memory_pool, test_host};
use crate::host::{ExecutionContext, RequestContext};

/// A host with nothing configured reports the documented defaults and no
/// request id.
#[tokio::test]
async fn an_unconfigured_host_reports_safe_defaults() {
    let host = test_host(memory_pool().await);
    let context = host.execution_context().await.expect("context");
    assert_eq!(context.site, "default");
    assert_eq!(context.locale, "en");
    assert_eq!(context.timezone, "UTC");
    assert_eq!(context.request_id, None);
}

/// The site is host-configured, while a request may narrow locale/timezone and
/// supply the correlation id. Clearing the request restores the defaults.
#[tokio::test]
async fn a_request_overrides_locale_and_timezone_but_never_the_site() {
    let host = test_host(memory_pool().await);
    host.set_execution_context(ExecutionContext {
        site: "acme".to_string(),
        locale: "es".to_string(),
        timezone: "Europe/Madrid".to_string(),
        request_id: Some("ignored".to_string()),
    });

    host.set_request_context(Some(RequestContext {
        request_id: Some("req-7".to_string()),
        locale: Some("pt-BR".to_string()),
        timezone: None,
    }));
    let context = host.execution_context().await.expect("context");
    assert_eq!(
        context.site, "acme",
        "the site is the host's, not the caller's"
    );
    assert_eq!(context.locale, "pt-BR");
    assert_eq!(
        context.timezone, "Europe/Madrid",
        "an absent request value falls back to the host default"
    );
    assert_eq!(context.request_id.as_deref(), Some("req-7"));

    // Jobs, streams and background calls clear the request facts.
    host.set_request_context(None);
    let context = host.execution_context().await.expect("context");
    assert_eq!(context.site, "acme");
    assert_eq!(context.locale, "es");
    assert_eq!(context.timezone, "Europe/Madrid");
    assert_eq!(context.request_id, None, "off a request there is no id");
}

/// `platform::log` accepts the four documented levels and rejects an unknown
/// one with the typed validation failure; the app name is added by the host,
/// not read from the message.
#[tokio::test]
async fn log_accepts_documented_levels_and_rejects_unknown_ones() {
    let host = test_host(memory_pool().await);
    for level in ["debug", "info", "warn", "error"] {
        host.log("demo", level, "started").expect("level");
    }

    let error = host
        .log("demo", "trace", "started")
        .expect_err("trace is outside the contract");
    assert!(
        matches!(
            crate::host::classify_host_error(&error),
            crate::host::HostError::ValidationFailed(_)
        ),
        "expected validation-failed, got {error:?}"
    );
}

/// The bridge and the null host apply the same checks, so a runtime with no
/// backend still refuses an empty or oversized message instead of logging it.
///
/// The bridge blocks on the host future the way a component import does; a
/// multi-thread runtime plus `block_in_place` is the production shape
/// (`run_plugin` → `block_in_place` → guest → import).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_null_bridge_keeps_the_same_log_limits() {
    use crate::ferris::framework::platform as wit_platform;
    use crate::ferris::framework::types::Error as WitError;
    use crate::host::{HostState, NullHost};
    use std::sync::Arc;

    let mut state = HostState::new(Arc::new(NullHost));
    state.set_plugin_name("demo");

    let context = tokio::task::block_in_place(|| {
        wit_platform::Host::context(&mut state).expect("default context")
    });
    assert_eq!(context.site, "default");
    assert_eq!(context.locale, "en");
    assert_eq!(context.timezone, "UTC");
    assert_eq!(context.request_id, None);

    tokio::task::block_in_place(|| {
        wit_platform::Host::log(&mut state, "info".to_string(), "hello".to_string())
            .expect("a valid line");
        for (level, message) in [
            ("trace".to_string(), "hello".to_string()),
            ("info".to_string(), "   ".to_string()),
        ] {
            let error = wit_platform::Host::log(&mut state, level, message)
                .expect_err("the null bridge validates too");
            assert!(
                matches!(error, WitError::ValidationFailed(_)),
                "expected validation-failed, got {error:?}"
            );
        }
    });
}
