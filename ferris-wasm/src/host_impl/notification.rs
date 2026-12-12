//! `notification` interface of [`HostApi`](crate::host::HostApi).

use super::RealHostApi;
use crate::host::{notification_sender, sms_port};
use anyhow::Result;
use ferris_core::Value;
use ferris_document::engine::EngineContext;

impl RealHostApi {
    // -- notification -------------------------------------------------------

    pub(super) async fn notification_send(
        &self,
        to: &str,
        channel: &str,
        title: &str,
        message: &str,
    ) -> Result<()> {
        let channels: Vec<&str> = channel
            .split(|c: char| c == ',' || c.is_whitespace())
            .filter(|c| !c.is_empty())
            .collect();
        if channels.is_empty() {
            anyhow::bail!(
                "notification channel must be one of: email, push, in-app, webhook, sms, all"
            );
        }
        for requested in &channels {
            match *requested {
                "all" => {
                    self.notify_in_app(to, title, message);
                    if let Some(sender) = notification_sender() {
                        sender.send(to, "email", title, message)?;
                        sender.send(to, "webhook", title, message)?;
                    } else {
                        tracing::warn!(
                            to,
                            "email/webhook not delivered: no notification sender configured"
                        );
                        // Tell the guest instead of claiming success: dropping
                        // email/webhook silently is how this stayed broken
                        //.
                        anyhow::bail!(
                            "in-app notification delivered, but email/webhook were not: \
                             the host has no notification sender configured"
                        );
                    }
                }
                "push" | "in-app" => self.notify_in_app(to, title, message),
                "sms" => self.notify_sms(to, title, message).await?,
                "email" | "webhook" => match notification_sender() {
                    Some(sender) => sender.send(to, requested, title, message)?,
                    None => {
                        tracing::warn!(
                            channel = *requested,
                            to,
                            "not delivered: no notification sender configured"
                        );
                        anyhow::bail!(
                            "notification channel `{requested}` has no delivery backend: \
                             the host has no notification sender configured"
                        );
                    }
                },
                other => {
                    anyhow::bail!(
                        "unsupported notification channel `{other}` \
                         (use email, push, in-app, webhook, sms or all)"
                    )
                }
            }
        }
        Ok(())
    }

    /// Deliver one SMS through the registered provider and record the attempt
    /// in `SMS Log`, whether it succeeded or not.
    ///
    /// The log write is best-effort: a missing `DocType` (a bare host in a
    /// unit test, an old install before the migration) must not turn a
    /// delivered SMS into a failed notification.
    async fn notify_sms(&self, to: &str, title: &str, message: &str) -> Result<()> {
        let outcome = super::sms::send_with(sms_port(), to, message).await;
        let (status, provider, provider_id, error) = match &outcome {
            Ok(receipt) => (
                "Sent",
                Some(receipt.provider.clone()),
                receipt.provider_id.clone(),
                None,
            ),
            Err(error) => ("Failed", None, None, Some(error.to_string())),
        };
        self.log_sms(to, title, message, status, provider, provider_id, error)
            .await;
        outcome.map(|_| ())
    }

    #[allow(clippy::too_many_arguments)]
    async fn log_sms(
        &self,
        to: &str,
        title: &str,
        message: &str,
        status: &str,
        provider: Option<String>,
        provider_id: Option<String>,
        error: Option<String>,
    ) {
        let service = Self::notification_service_user();
        let mut ctx = EngineContext::new("SMS Log", "");
        ctx.user = Some(service.clone());
        let data = serde_json::json!({
            "sms_to": to,
            "title": title,
            "message": message,
            "status": status,
            "provider": provider,
            "provider_id": provider_id,
            "error": error,
        });
        if let Err(error) = self
            .engine
            .create_owned_by(&ctx, service.id.as_str(), Value::from_json(data))
            .await
        {
            tracing::warn!(%error, to, "SMS Log row not written");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_impl::http::HttpPolicy;
    use ferris_document::engine::{DocumentEngine, EngineContext, ListQuery};
    use ferris_schema::{DoctypeMeta, FieldMeta};
    use parking_lot::Mutex;
    use std::collections::HashMap;
    use std::sync::Arc;

    fn register_sms_log() {
        ferris_schema::register_doctype(
            DoctypeMeta::new("SMS Log", "System")
                .field(FieldMeta::data("sms_to"))
                .field(FieldMeta::data("title"))
                .field(FieldMeta::data("message"))
                .field(FieldMeta::data("status"))
                .field(FieldMeta::data("provider"))
                .field(FieldMeta::data("provider_id"))
                .field(FieldMeta::data("error")),
        );
    }

    fn host(pool: ferris_db::Db) -> RealHostApi {
        RealHostApi {
            engine: DocumentEngine::new(pool.clone()),
            pool,
            job_queue: Arc::new(Mutex::new(None)),
            scheduler_runtime: Arc::new(Mutex::new(None)),
            streams: Mutex::new(HashMap::new()),
            stream_buffers: Mutex::new(HashMap::new()),
            current_user: Mutex::new(None),
            context: Mutex::new(crate::host::ExecutionContext::default()),
            request_context: Mutex::new(crate::host::RequestContext::default()),
            certificate_service: Mutex::new(false),
            http: HttpPolicy::from_env(),
        }
    }

    /// Without a provider the channel fails closed **and** leaves an audit row:
    /// the guest is told the SMS did not leave, and the operator can see why.
    #[tokio::test]
    async fn sms_without_configuration_fails_closed_and_is_logged() {
        register_sms_log();
        let pool = ferris_db::memory_db().await.expect("memory db");
        let host = host(pool.clone());

        let error = host
            .notify_sms("+34600000000", "Alerta", "hola")
            .await
            .expect_err("no provider must not claim delivery");
        assert!(error.to_string().contains("not configured"), "{error}");

        let engine = DocumentEngine::new(pool);
        let mut ctx = EngineContext::new("SMS Log", "");
        ctx.user = Some(RealHostApi::notification_service_user());
        let mut query = ListQuery::default();
        query.limit = Some(10);
        let (docs, total) = engine.list(&ctx, &query).await.expect("SMS Log list");
        assert_eq!(total, 1, "the failed attempt must be recorded");
        assert_eq!(
            docs[0].get("status").and_then(Value::as_str),
            Some("Failed")
        );
        assert_eq!(
            docs[0].get("sms_to").and_then(Value::as_str),
            Some("+34600000000")
        );
        assert!(
            docs[0]
                .get("error")
                .and_then(Value::as_str)
                .is_some_and(|value| value.contains("not configured"))
        );
    }
}
