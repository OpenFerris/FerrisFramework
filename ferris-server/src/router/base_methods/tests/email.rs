//! `email.send`: the 200/403/404 paths through the installed transport.

use super::*;
use crate::background::{EmailHub, build_email_hub};
use crate::roles::ServerRoles;
use crate::server::ServerSettings;
use ferris_core::{Config, DatabaseConfig};
use ferris_jobs::ports::JobQueuePort;
use ferris_jobs::{JobQueue, QueueConfig};
use std::sync::Arc;

async fn hub(pool: &ferris_db::Db) -> Arc<EmailHub> {
    let mut config = Config::default();
    config.features.email = true;
    // A deliberately invalid Redis URL makes `build_queue` take the database
    // path immediately instead of waiting for a TCP failure.
    config.redis.url = "not-a-redis-url".to_string();
    config.email.accounts = vec![ferris_core::config::EmailAccountConfig {
        name: "test".to_string(),
        email: "sender@base.test".to_string(),
        smtp_host: "smtp.example.test".to_string(),
        smtp_port: 465,
        smtp_username: String::new(),
        smtp_password: String::new(),
        smtp_tls: true,
        smtp_starttls: false,
        imap_host: None,
        imap_port: None,
        imap_username: None,
        imap_password: None,
        imap_tls: false,
        imap_starttls: false,
    }];
    let settings = ServerSettings::new(
        "127.0.0.1".to_string(),
        0,
        ServerRoles::default(),
        DatabaseConfig::default(),
        config,
    );
    let queue = JobQueue::new_db(QueueConfig::default(), pool.clone());
    queue.init().await.expect("job queue");
    let runtime: Arc<dyn ferris_core::ports::JobRuntime> =
        Arc::new(JobQueuePort::new(Arc::new(queue)));
    Arc::new(
        build_email_hub(&settings, pool, runtime)
            .await
            .expect("the test hub builds"),
    )
}

#[tokio::test]
async fn email_send_queues_and_respects_the_manager_gate() {
    let (api, _guard) = isolated().await;
    let methods = MethodRegistry::new();
    install_core(&methods, &api);
    let _ = ferris_email::install_transport(hub(&api.pool).await);
    install_email(&methods, &api);
    assert!(methods.contains(EMAIL_SEND_METHOD));

    let queued = as_user(
        &methods,
        EMAIL_SEND_METHOD,
        json!({
            "to": ["dest@base.test"],
            "subject": "Hello",
            "body": "From the base method",
        }),
        Some(admin()),
    )
    .await
    .expect("a configured hub queues the message");
    assert_eq!(queued.get("queued").and_then(Value::as_bool), Some(true));

    let denied = as_user(
        &methods,
        EMAIL_SEND_METHOD,
        json!({
            "to": ["dest@base.test"],
            "subject": "Hello",
            "body": "Not allowed",
        }),
        Some(outsider("mailer")),
    )
    .await
    .expect_err("without a reference the route needs System Manager");
    assert_eq!(status(denied), 403);

    // A named document is the other path: a missing one is 404, not 403.
    let missing = as_user(
        &methods,
        EMAIL_SEND_METHOD,
        json!({
            "to": ["dest@base.test"],
            "subject": "Hello",
            "body": "Missing reference",
            "reference_doctype": PROBE,
            "reference_name": "MISSING",
        }),
        Some(admin()),
    )
    .await
    .expect_err("the reference document does not exist");
    assert_eq!(status(missing), 404);
}
