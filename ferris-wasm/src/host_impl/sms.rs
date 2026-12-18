//! The `sms` channel's delivery backend.
//!
//! The framework does not bundle a vendor SDK. The shipped provider is a plain
//! HTTP webhook: a `POST` with `{"to","message","from"?}` and, when a token is
//! configured, `Authorization: Bearer <token>`. A 2xx is success; the optional
//! JSON body's `id`/`message_id` is stored as the provider id. An installation
//! that needs Twilio or an internal gateway registers its own
//! [`SmsPort`](crate::host::SmsPort) with [`crate::host::set_sms_port`].
//!
//! Configuration is environment-only so no secret enters `ferris.toml`:
//!
//! * `FERRIS_SMS_WEBHOOK_URL` — required; absent disables the channel.
//! * `FERRIS_SMS_WEBHOOK_TOKEN` — optional bearer token.
//! * `FERRIS_SMS_FROM` — optional sender id forwarded to the provider.
//! * `FERRIS_SMS_TIMEOUT_SECS` — optional request timeout, default 10.

use std::sync::Arc;
use std::time::Duration;

use crate::host::{SmsPort, SmsReceipt, set_sms_port};
use anyhow::{Context, Result, bail};

/// Webhook URL. Absent means the `sms` channel is not configured.
pub const SMS_WEBHOOK_URL_ENV: &str = "FERRIS_SMS_WEBHOOK_URL";
/// Optional bearer token for the webhook.
pub const SMS_WEBHOOK_TOKEN_ENV: &str = "FERRIS_SMS_WEBHOOK_TOKEN";
/// Optional sender id forwarded in the payload.
pub const SMS_FROM_ENV: &str = "FERRIS_SMS_FROM";
/// Optional timeout, in seconds.
pub const SMS_TIMEOUT_SECS_ENV: &str = "FERRIS_SMS_TIMEOUT_SECS";

/// A webhook provider configuration.
#[derive(Debug, Clone)]
pub struct SmsWebhookConfig {
    pub url: String,
    pub token: Option<String>,
    pub from: Option<String>,
    pub timeout: Duration,
}

impl SmsWebhookConfig {
    /// Read the provider from the environment, or `None` when no URL is set.
    #[must_use]
    pub fn from_env() -> Option<Self> {
        let url = std::env::var(SMS_WEBHOOK_URL_ENV).ok()?;
        let url = url.trim().to_string();
        if url.is_empty() {
            return None;
        }
        let token = non_empty_env(SMS_WEBHOOK_TOKEN_ENV);
        let from = non_empty_env(SMS_FROM_ENV);
        let timeout = std::env::var(SMS_TIMEOUT_SECS_ENV)
            .ok()
            .and_then(|raw| raw.trim().parse::<u64>().ok())
            .filter(|seconds| *seconds > 0)
            .map_or(Duration::from_secs(10), Duration::from_secs);
        Some(Self {
            url,
            token,
            from,
            timeout,
        })
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// The framework's default SMS provider: one HTTP webhook.
#[derive(Debug)]
pub struct WebhookSms {
    url: reqwest::Url,
    token: Option<String>,
    from: Option<String>,
    client: reqwest::Client,
}

impl WebhookSms {
    /// Build a provider from an explicit URL and optional secrets.
    ///
    /// # Errors
    ///
    /// Rejects a non-HTTP(S) URL or a client that cannot be built.
    pub fn new(
        url: &str,
        token: Option<String>,
        from: Option<String>,
        timeout: Duration,
    ) -> Result<Self> {
        let url = reqwest::Url::parse(url.trim()).context("invalid SMS webhook URL")?;
        if !matches!(url.scheme(), "http" | "https") {
            bail!("the SMS webhook must be http(s), not `{}`", url.scheme());
        }
        let client = reqwest::Client::builder()
            .timeout(timeout)
            .build()
            .context("could not build the SMS webhook client")?;
        Ok(Self {
            url,
            token,
            from,
            client,
        })
    }

    /// Build from [`SmsWebhookConfig`].
    ///
    /// # Errors
    ///
    /// See [`WebhookSms::new`].
    pub fn from_config(config: SmsWebhookConfig) -> Result<Self> {
        Self::new(&config.url, config.token, config.from, config.timeout)
    }
}

#[async_trait::async_trait]
impl SmsPort for WebhookSms {
    async fn send_sms(&self, to: &str, message: &str) -> Result<SmsReceipt> {
        let to = to.trim();
        if to.is_empty() {
            bail!("sms recipient is empty");
        }
        if message.trim().is_empty() {
            bail!("sms message is empty");
        }
        let mut payload = serde_json::Map::new();
        payload.insert("to".to_string(), serde_json::Value::String(to.to_string()));
        payload.insert(
            "message".to_string(),
            serde_json::Value::String(message.to_string()),
        );
        if let Some(from) = &self.from {
            payload.insert("from".to_string(), serde_json::Value::String(from.clone()));
        }
        let mut request = self.client.post(self.url.clone()).json(&payload);
        if let Some(token) = &self.token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.context("SMS webhook request failed")?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            bail!("SMS webhook answered {status}: {}", truncate(&body, 512));
        }
        let provider_id = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| {
                value
                    .get("id")
                    .or_else(|| value.get("message_id"))
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string)
            });
        Ok(SmsReceipt {
            provider: "webhook".to_string(),
            provider_id,
        })
    }
}

/// Register the env-configured webhook, if any.
///
/// Returns `true` when a provider was installed. A malformed URL logs a warning
/// and leaves the channel unconfigured (fail closed) instead of aborting boot.
#[must_use]
pub fn install_sms_from_env() -> bool {
    let Some(config) = SmsWebhookConfig::from_env() else {
        tracing::info!("sms: no {SMS_WEBHOOK_URL_ENV}; the `sms` notification channel is disabled");
        return false;
    };
    match WebhookSms::from_config(config) {
        Ok(provider) => {
            let installed = set_sms_port(Arc::new(provider));
            if !installed {
                tracing::warn!("sms: a provider was already registered; keeping the first one");
            }
            installed
        }
        Err(error) => {
            tracing::warn!(%error, "sms: invalid webhook configuration; channel disabled");
            false
        }
    }
}

/// Deliver through `port`, or fail closed when the host has no SMS provider.
///
/// Kept separate from [`crate::host_impl::RealHostApi`] so the contract (and the
/// absence of configuration) is testable without the global registry.
pub(super) async fn send_with(
    port: Option<Arc<dyn SmsPort>>,
    to: &str,
    message: &str,
) -> Result<SmsReceipt> {
    match port {
        Some(port) => port.send_sms(to, message).await,
        None => bail!(
            "the `sms` channel is not configured: set {SMS_WEBHOOK_URL_ENV} or register an SmsPort"
        ),
    }
}

fn truncate(value: &str, limit: usize) -> String {
    let mut out: String = value.chars().take(limit).collect();
    if value.chars().count() > limit {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;

    struct FakeSms {
        calls: Mutex<Vec<(String, String)>>,
    }

    #[async_trait::async_trait]
    impl SmsPort for FakeSms {
        async fn send_sms(&self, to: &str, message: &str) -> Result<SmsReceipt> {
            self.calls
                .lock()
                .push((to.to_string(), message.to_string()));
            Ok(SmsReceipt {
                provider: "fake".to_string(),
                provider_id: Some("m-1".to_string()),
            })
        }
    }

    #[tokio::test]
    async fn the_port_contract_returns_the_provider_receipt() {
        let port = Arc::new(FakeSms {
            calls: Mutex::new(Vec::new()),
        });
        let receipt = send_with(Some(port.clone()), "+34600000000", "hola")
            .await
            .expect("the fake provider accepts");
        assert_eq!(receipt.provider, "fake");
        assert_eq!(receipt.provider_id.as_deref(), Some("m-1"));
        assert_eq!(
            port.calls.lock().as_slice(),
            &[("+34600000000".to_string(), "hola".to_string())]
        );
    }

    #[tokio::test]
    async fn no_configuration_fails_closed() {
        let error = send_with(None, "+34600000000", "hola")
            .await
            .expect_err("no provider must not claim delivery");
        assert!(error.to_string().contains("not configured"), "{error}");
    }

    #[test]
    fn the_webhook_rejects_a_non_http_url() {
        let error = WebhookSms::new("file:///etc/passwd", None, None, Duration::from_secs(1))
            .expect_err("file URLs must be refused");
        assert!(error.to_string().contains("http"), "{error}");
        assert!(
            WebhookSms::new(
                "https://sms.example/send",
                None,
                None,
                Duration::from_secs(1)
            )
            .is_ok()
        );
    }

    #[test]
    fn a_parsed_config_builds_a_provider() {
        // The environment is process-wide; the pure rule is what matters here.
        let config = SmsWebhookConfig {
            url: "https://sms.example/send".to_string(),
            token: None,
            from: None,
            timeout: Duration::from_secs(10),
        };
        assert!(WebhookSms::from_config(config).is_ok());
    }
}
