//! OAuth configuration adapters over `ferris-auth`'s OAuth2/OIDC types.
//!
//! The catalog models three DocTypes that all describe an OAuth client —
//! [`Social Login Key`](super::names::SOCIAL_LOGIN_KEY) (this install as the
//! client of an external provider), [`OAuth Provider`](super::names::OAUTH_PROVIDER)
//! (same shape, self-documenting) and [`Connected App`](super::names::CONNECTED_APP)
//! — and this module turns those stored rows into the
//! [`OAuthProviderConfig`] [`ferris_auth::oauth`] understands:
//! [`load_social_login_keys`] / [`load_connected_apps`] read the enabled DocType
//! rows, so the runtime reads OAuth clients from the database instead of a
//! static list.
//!
//! The authorization-code dance and the token/userinfo calls are `ferris-auth`'s
//! and are driven by the host's OAuth routes, not here.

use ferris_auth::oauth::{OAuthProviderConfig, PkceMethod};
use ferris_core::secret::SecretValue;
use ferris_core::{Error, Result, ValidationError, Value};

use super::names::{CONNECTED_APP, SOCIAL_LOGIN_KEY};
use super::state::{IntegrationsContext, ValueMap};
use super::store;

fn str_field(doc: &Value, key: &str) -> String {
    doc.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

/// A `Check` field as a boolean (`true`/`"1"`/`1`), accepting the shapes the
/// document engine stores.
fn flag(doc: &Value, key: &str) -> Option<bool> {
    match doc.get(key) {
        Some(Value::Bool(value)) => Some(*value),
        Some(Value::Number(value)) => value.as_i64().map(|number| number != 0),
        Some(Value::String(value)) => match value.as_str() {
            "1" | "true" | "yes" => Some(true),
            "0" | "false" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

/// Whether a configuration row is enabled (absent → enabled).
fn is_enabled(doc: &Value) -> bool {
    flag(doc, "enabled").unwrap_or(true)
}

fn build_config(
    name: &str,
    doc: &Value,
    secret: Option<&SecretValue>,
    require_redirect: bool,
) -> Result<OAuthProviderConfig> {
    let client_id = str_field(doc, "client_id");
    let client_secret = secret.map_or_else(String::new, |value| value.expose().to_string());
    let auth_url = str_field(doc, "authorization_uri");
    let token_url = str_field(doc, "token_uri");
    let userinfo_uri = str_field(doc, "userinfo_uri");
    let redirect_uri = str_field(doc, "redirect_uri");

    if name.is_empty() {
        return Err(Error::Validation(ValidationError::Required(
            "OAuth provider name".to_string(),
        )));
    }
    if client_id.is_empty() || auth_url.is_empty() || token_url.is_empty() {
        return Err(Error::Validation(ValidationError::Required(format!(
            "OAuth provider `{name}` client_id, authorization_uri or token_uri"
        ))));
    }
    if require_redirect && redirect_uri.is_empty() {
        return Err(Error::Validation(ValidationError::Required(format!(
            "OAuth provider `{name}` redirect_uri"
        ))));
    }

    Ok(OAuthProviderConfig {
        name: name.to_string(),
        client_id,
        client_secret,
        auth_url,
        token_url,
        user_info_url: (!userinfo_uri.is_empty()).then_some(userinfo_uri),
        device_auth_url: None,
        scopes: split_scopes(&str_field(doc, "scopes")),
        // PKCE is on by default (RFC 7636 S256); a `pkce` custom field set to
        // `0`/`false` opts a provider that rejects it out.
        pkce_enabled: flag(doc, "pkce").unwrap_or(true),
        pkce_method: PkceMethod::S256,
        redirect_uris: if redirect_uri.is_empty() {
            Vec::new()
        } else {
            vec![redirect_uri]
        },
        // A DocType-declared provider gets the secure default; a row whose
        // userinfo omits `email_verified` is refused at login rather than
        // trusted. OIDC is not implemented, so the token is never validated.
        require_verified_email: true,
        oidc: false,
    })
}

fn split_scopes(raw: &str) -> Vec<String> {
    raw.split(|c: char| " ,\n".contains(c))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// A `Social Login Key` or `OAuth Provider` row as a provider config.
///
/// `secret` is the decrypted `client_secret` (the row's own value is the read
/// mask). Prefer [`load_provider`], which reads both halves together.
///
/// # Errors
///
/// Fails when the row is missing the provider name, `client_id`,
/// `authorization_uri` or `token_uri`, or the required `redirect_uri`.
pub fn provider_config(doc: &Value, secret: Option<&SecretValue>) -> Result<OAuthProviderConfig> {
    build_config(&str_field(doc, "provider_name"), doc, secret, true)
}

/// A `Connected App` row as a provider config (name comes from `app_name`).
///
/// # Errors
///
/// Same validation contract as [`provider_config`].
pub fn connected_app_config(
    doc: &Value,
    secret: Option<&SecretValue>,
) -> Result<OAuthProviderConfig> {
    build_config(&str_field(doc, "app_name"), doc, secret, true)
}

/// Load a `Social Login Key`/`OAuth Provider` document and its decrypted
/// `client_secret` in one call — the safe default for a caller that only has a
/// document name.
///
/// # Errors
///
/// Propagates the read, decryption and configuration errors; see
/// [`provider_config`].
pub async fn load_provider(
    state: &IntegrationsContext,
    doctype: &str,
    name: &str,
) -> Result<OAuthProviderConfig> {
    let document = store::get(state, doctype, name).await?;
    let mut secrets = store::secrets(state, doctype, name, &["client_secret"]).await?;
    let secret = secrets.remove("client_secret");
    provider_config(&document, secret.as_ref())
}

/// [`load_provider`] for the `Connected App` DocType.
///
/// # Errors
///
/// See [`load_provider`].
pub async fn load_connected_app(
    state: &IntegrationsContext,
    name: &str,
) -> Result<OAuthProviderConfig> {
    let document = store::get(state, CONNECTED_APP, name).await?;
    let mut secrets = store::secrets(state, CONNECTED_APP, name, &["client_secret"]).await?;
    let secret = secrets.remove("client_secret");
    connected_app_config(&document, secret.as_ref())
}

/// Every enabled `Social Login Key` row as a provider config.
///
/// Disabled rows are skipped; an enabled row with an invalid configuration
/// fails the whole call instead of disappearing, so a typo is visible to the
/// operator rather than silently removing a login option.
///
/// # Errors
///
/// Propagates the list/secret read errors and the validation from
/// [`provider_config`].
pub async fn load_social_login_keys(
    state: &IntegrationsContext,
) -> Result<Vec<OAuthProviderConfig>> {
    load_all(state, SOCIAL_LOGIN_KEY, provider_config).await
}

/// Every enabled `Connected App` row as a provider config.
///
/// # Errors
///
/// Same contract as [`load_social_login_keys`], with [`connected_app_config`].
pub async fn load_connected_apps(state: &IntegrationsContext) -> Result<Vec<OAuthProviderConfig>> {
    load_all(state, CONNECTED_APP, connected_app_config).await
}

async fn load_all(
    state: &IntegrationsContext,
    doctype: &str,
    build: fn(&Value, Option<&SecretValue>) -> Result<OAuthProviderConfig>,
) -> Result<Vec<OAuthProviderConfig>> {
    let rows = store::list(state, doctype, ValueMap::new()).await?;
    let mut configs = Vec::with_capacity(rows.len());
    for row in rows {
        if !is_enabled(&row) {
            continue;
        }
        let Some(name) = row.get("name").and_then(|value| value.as_str()) else {
            continue;
        };
        let mut secrets = store::secrets(state, doctype, name, &["client_secret"]).await?;
        let secret = secrets.remove("client_secret");
        configs.push(build(&row, secret.as_ref())?);
    }
    Ok(configs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::testing::{exclusive, test_context};

    fn secret() -> SecretValue {
        SecretValue::new("csecret")
    }

    fn row(auth_url: &str, token_url: &str, with_redirect: bool) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("provider_name".into(), serde_json::json!("mock"));
        obj.insert("client_id".into(), serde_json::json!("cid"));
        obj.insert("client_secret".into(), serde_json::json!("csecret"));
        obj.insert("authorization_uri".into(), serde_json::json!(auth_url));
        obj.insert("token_uri".into(), serde_json::json!(token_url));
        obj.insert("userinfo_uri".into(), serde_json::json!(""));
        obj.insert("scopes".into(), serde_json::json!("openid email"));
        if with_redirect {
            obj.insert(
                "redirect_uri".into(),
                serde_json::json!("http://localhost/cb"),
            );
        }
        Value::from_json(serde_json::Value::Object(obj))
    }

    #[test]
    fn config_requires_the_critical_fields() {
        let doc = row(
            "https://auth.example/authorize",
            "https://auth.example/token",
            true,
        );
        let cfg = provider_config(&doc, Some(&secret())).expect("valid config");
        assert_eq!(cfg.name, "mock");
        assert_eq!(cfg.client_id, "cid");
        assert_eq!(cfg.scopes, vec!["openid", "email"]);
        assert_eq!(cfg.redirect_uris, vec!["http://localhost/cb"]);

        let missing = row("", "https://auth.example/token", true);
        assert!(provider_config(&missing, Some(&secret())).is_err());

        let no_redirect = row("https://a/x", "https://a/t", false);
        assert!(provider_config(&no_redirect, Some(&secret())).is_err());
    }

    #[test]
    fn a_pkce_custom_field_can_opt_a_provider_out() {
        let mut doc = row(
            "https://auth.example/authorize",
            "https://auth.example/token",
            true,
        );
        if let Value::Object(fields) = &mut doc {
            fields.insert("pkce".to_string(), Value::Bool(false));
        }
        let cfg = provider_config(&doc, Some(&secret())).unwrap();
        assert!(!cfg.pkce_enabled);
    }

    /// INT-01: the runtime reads enabled `Social Login Key` rows instead of a
    /// static provider list; a disabled row is skipped.
    #[tokio::test]
    async fn enabled_social_login_keys_are_loaded_from_the_doctype() {
        let _exclusive = exclusive().await;
        let ctx = test_context().await;

        for (name, enabled) in [("pkce-live", true), ("pkce-off", false)] {
            store::create(
                &ctx,
                SOCIAL_LOGIN_KEY,
                Value::from_json(serde_json::json!({
                    "provider_name": name,
                    "client_id": "cid",
                    "client_secret": "csecret",
                    "authorization_uri": "https://auth.example/authorize",
                    "token_uri": "https://auth.example/token",
                    "redirect_uri": "http://localhost/cb",
                    "enabled": enabled,
                })),
            )
            .await
            .expect("provider row");
        }

        let configs = load_social_login_keys(&ctx).await.expect("providers");
        let ours: Vec<_> = configs
            .iter()
            .filter(|config| config.name == "pkce-live" || config.name == "pkce-off")
            .collect();
        assert_eq!(ours.len(), 1, "only the enabled row is loaded");
        assert_eq!(ours[0].name, "pkce-live");
        assert!(ours[0].pkce_enabled, "PKCE is on by default");
    }

    /// The H3 regression for OAuth: the stored secret is encrypted, the document
    /// read only carries the mask, and `load_provider` is the path that gets the
    /// plaintext back to `OAuthProviderConfig` (whose `Debug` redacts it).
    #[tokio::test]
    async fn load_provider_decrypts_the_stored_client_secret() {
        use super::super::names::SOCIAL_LOGIN_KEY;

        let _exclusive = exclusive().await;
        let ctx = test_context().await;
        let created = store::create(
            &ctx,
            SOCIAL_LOGIN_KEY,
            Value::from_json(serde_json::json!({
                "provider_name": "mock",
                "client_id": "cid",
                "client_secret": "csecret",
                "authorization_uri": "https://auth.example/authorize",
                "token_uri": "https://auth.example/token",
                "redirect_uri": "http://localhost/cb",
            })),
        )
        .await
        .expect("provider row");
        let name = created
            .get("name")
            .and_then(Value::as_str)
            .expect("row name")
            .to_string();

        let config = load_provider(&ctx, SOCIAL_LOGIN_KEY, &name)
            .await
            .expect("provider config");
        assert_eq!(config.client_id, "cid");
        assert_eq!(config.client_secret, "csecret");
        assert!(
            !format!("{config:?}").contains("csecret"),
            "the config's Debug must stay redacted"
        );

        let masked = store::get(&ctx, SOCIAL_LOGIN_KEY, &name)
            .await
            .expect("document read");
        assert_eq!(
            masked.get("client_secret").and_then(Value::as_str),
            Some("********"),
            "an ordinary read never hands out the plaintext"
        );
    }
}
