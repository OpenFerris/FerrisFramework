//! The operator behind an app lifecycle command, and its audit trail.
//!
//! `ferris app install`, `ferris migrate` and the `site` install/migrate/
//! uninstall commands are run by the site operator on a machine, not by an
//! HTTP session. They therefore act as the explicit principal
//! [`OPERATOR_ID`] with `System Manager`, so a lifecycle hook can seed its
//! `DocTypes` and the audit row names a real principal instead of `Guest`.
//!
//! The audit event is the Core [`AuditEvent::AppLifecycle`]: recording it is
//! enough for an in-process sink (the server installs one), and when the
//! command has the site's database it also writes the `Activity Log` row the
//! server's sink would have written.

use ferris_core::audit::{AuditEvent, record as record_event};
use ferris_core::{User, UserType};

/// The principal a site/app lifecycle command runs as.
pub const OPERATOR_ID: &str = "site-operator";

/// The explicit operator principal: id `site-operator`, role `System Manager`.
#[must_use]
pub fn operator_user() -> User {
    let mut user = User::system_user(
        format!("{OPERATOR_ID}@ferris.local"),
        OPERATOR_ID.to_string(),
    );
    user.id = OPERATOR_ID.to_string();
    user.user_type = UserType::SystemUser;
    user.roles = vec!["System Manager".to_string()];
    user
}

/// Emit one `app install`/`migrate`/`uninstall` audit event.
///
/// `pool` is the site's database when the command has one; the `Activity Log`
/// row is then written with [`OPERATOR_ID`] as its user. The global catalogue
/// has no site database, so it emits the Core event (visible to any installed
/// sink) and the operator-visible log line.
pub fn record(pool: Option<&ferris_db::Db>, app: &str, action: &str) {
    let event = AuditEvent::AppLifecycle {
        app: app.to_string(),
        action: action.to_string(),
        principal: OPERATOR_ID.to_string(),
    };
    tracing::info!(app, action, principal = OPERATOR_ID, "{event}");
    record_event(event);
    let Some(pool) = pool else {
        return;
    };
    let result = crate::runtime::block_on_runtime(Some(1)).map(|rt| {
        // The CLI may not have booted the server catalogue, so the audit
        // DocTypes are registered here before the row is written; the call is
        // idempotent.
        ferris_auth::doctypes::register_doctypes();
        rt.block_on(ferris_server::observability::record_activity(
            pool,
            &format!("app_{action}"),
            OPERATOR_ID,
            "",
            &format!("App `{app}`: {action}"),
        ));
    });
    if let Err(error) = result {
        tracing::warn!(app, action, %error, "app lifecycle audit row not written");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex, Once};

    static SINK: Once = Once::new();
    static EVENTS: Mutex<Vec<AuditEvent>> = Mutex::new(Vec::new());

    /// Lifecycle commands bind the explicit operator, never an implicit admin
    /// and never `Guest`.
    #[test]
    fn the_operator_is_the_site_operator_with_system_manager() {
        let user = operator_user();
        assert_eq!(user.id, OPERATOR_ID);
        assert_eq!(user.user_type, UserType::SystemUser);
        assert_eq!(user.roles, vec!["System Manager".to_string()]);
    }

    /// The audit event names the app, the action and `site-operator`.
    #[test]
    fn a_lifecycle_event_names_the_operator() {
        SINK.call_once(|| {
            let _ = ferris_core::audit::set_sink(Arc::new(|event| {
                EVENTS
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push(event.clone());
            }));
        });
        record(None, "audit-test-app", "install");
        let events = EVENTS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        assert!(
            events.iter().any(|event| matches!(
                event,
                AuditEvent::AppLifecycle { app, action, principal }
                    if app == "audit-test-app" && action == "install" && principal == OPERATOR_ID
            )),
            "the lifecycle event did not reach the audit sink: {events:?}"
        );
        drop(events);
    }

    /// With the site's database, the event is also an `Activity Log` row whose
    /// user is `site-operator`.
    #[test]
    fn a_lifecycle_event_is_an_activity_log_row_in_the_site_database() {
        let path = std::env::temp_dir().join(format!(
            "ferris-lifecycle-audit-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |duration| duration.as_nanos())
        ));
        let runtime = crate::runtime::block_on_runtime(Some(1)).expect("runtime");
        let pool = runtime
            .block_on(ferris_db::create_pool(&ferris_core::DatabaseConfig {
                r#type: ferris_core::DatabaseType::SQLite,
                name: path.display().to_string(),
                max_connections: 2,
                min_connections: 1,
                ..ferris_core::DatabaseConfig::default()
            }))
            .expect("file database");
        drop(runtime);

        record(Some(&pool), "audit-log-app", "install");

        let runtime = crate::runtime::block_on_runtime(Some(1)).expect("runtime");
        let rows = runtime
            .block_on(async {
                let engine = ferris_document::engine::DocumentEngine::new(pool.clone());
                let mut ctx = ferris_document::engine::EngineContext::new("Activity Log", "");
                ctx.user = Some(operator_user());
                engine
                    .list(&ctx, &ferris_document::engine::ListQuery::default())
                    .await
            })
            .expect("Activity Log read");
        let row = rows
            .0
            .iter()
            .find(|row| {
                row.get("subject").and_then(ferris_core::Value::as_str)
                    == Some("App `audit-log-app`: install")
            })
            .expect("the lifecycle row exists");
        assert_eq!(
            row.get("user").and_then(ferris_core::Value::as_str),
            Some(OPERATOR_ID)
        );
        assert_eq!(
            row.get("operation").and_then(ferris_core::Value::as_str),
            Some("app_install")
        );
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
    }
}
