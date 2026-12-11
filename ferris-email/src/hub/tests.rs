//! Hub construction over a memory database and a fake job runtime.

use std::sync::{Arc, Mutex};

use ferris_core::ports::{BoxResultFuture, JobRequest, JobRuntime, QueueSnapshot};

use super::*;

/// Records every enqueue and answers with a synthetic id.
#[derive(Default)]
struct FakeRuntime {
    requests: Mutex<Vec<JobRequest>>,
}

impl JobRuntime for FakeRuntime {
    fn enqueue<'a>(&'a self, request: &'a JobRequest) -> BoxResultFuture<'a, String> {
        Box::pin(async move {
            self.requests
                .lock()
                .expect("fake runtime lock")
                .push(request.clone());
            Ok(format!("job-{}", self.requests.lock().expect("lock").len()))
        })
    }

    fn snapshot<'a>(&'a self, queue: &'a str) -> BoxResultFuture<'a, QueueSnapshot> {
        Box::pin(async move {
            Ok(QueueSnapshot {
                queue: queue.to_string(),
                queued: 0,
                processing: 0,
                completed: 0,
                failed: 0,
                dead_letter: 0,
            })
        })
    }

    fn default_queue(&self) -> &str {
        "default"
    }

    fn purge_terminal<'a>(
        &'a self,
        _before: chrono::DateTime<chrono::Utc>,
    ) -> BoxResultFuture<'a, usize> {
        Box::pin(async move { Ok(0) })
    }
}

fn config_with_account() -> ferris_core::Config {
    let mut config = ferris_core::Config::default();
    config.features.email = true;
    config.email.accounts = vec![ferris_core::config::EmailAccountConfig {
        name: "soporte".to_string(),
        email: "soporte@example.com".to_string(),
        smtp_host: "smtp.example.com".to_string(),
        smtp_port: 587,
        smtp_username: "soporte".to_string(),
        smtp_password: "smtp-secret".to_string(),
        smtp_tls: false,
        smtp_starttls: true,
        imap_host: None,
        imap_port: None,
        imap_username: None,
        imap_password: None,
        imap_tls: false,
        imap_starttls: false,
    }];
    config
}

#[tokio::test]
async fn build_hub_reads_the_accounts_and_queues_through_the_runtime_port() {
    let db = ferris_db::memory_db().await.expect("memory db");
    let runtime = Arc::new(FakeRuntime::default());
    let hub = build_hub(&config_with_account(), db, runtime.clone())
        .await
        .expect("hub");

    let accounts = hub.accounts().list_accounts();
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].config.name, "soporte");
    assert_eq!(hub.default_account(), "soporte");

    let email = crate::Email::new(
        String::new(),
        vec!["ada@example.com".to_string()],
        "Hello".to_string(),
    )
    .with_text("Body".to_string());
    hub.queue_email(email).await.expect("queued");

    let requests = runtime.requests.lock().expect("lock");
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].job_type, "send_email");
    assert_eq!(requests[0].queue.as_deref(), Some("email"));
}

#[tokio::test]
async fn the_hub_is_installed_only_once() {
    let db = ferris_db::memory_db().await.expect("memory db");
    let first = Arc::new(
        build_hub(
            &config_with_account(),
            db.clone(),
            Arc::new(FakeRuntime::default()),
        )
        .await
        .expect("first hub"),
    );
    let second = Arc::new(
        build_hub(&config_with_account(), db, Arc::new(FakeRuntime::default()))
            .await
            .expect("second hub"),
    );

    assert!(install_hub(first.clone()), "the first installation wins");
    assert!(
        !install_hub(second),
        "a second boot must not swap the live hub"
    );
    let installed = hub().expect("installed hub");
    assert!(Arc::ptr_eq(&installed, &first));
}
