//! LDAP directory adapters.
//!
//! [`config_from_settings`] reads the `LDAP Settings` Single and derives the
//! concrete directory operations the runtime needs — the user's bind DN, the
//! search base and the search filter from the stored templates — with RFC 4515
//! filter escaping done in Rust. [`load_config`] adds the decrypted
//! `bind_password` (a `Secret` field) when the configuration uses a service
//! account.
//!
//! [`LdapConnector`] is the transport seam. The crate ships the real
//! [`transport::Ldap3Connector`] behind the `ldap` feature and
//! [`provider::LdapLoginProvider`], which implements
//! [`ferris_auth::login::ExternalLoginProvider`] and maps a directory identity
//! onto the local `User`. Tests drive the mapping and the transport separately:
//! a fake connector pins the derived values, and a loopback TCP server pins the
//! `ldap3` wire path without an external directory.
//!
//! # Policy
//!
//! When `LDAP Settings.enabled` is on, the directory is authoritative for the
//! first factor. A local password is only tried when
//! `allow_local_fallback` is explicitly enabled (default `false`), so an
//! unreachable or rejecting directory never turns into a local-password bypass.
//! Roles are never copied from the directory onto an existing account: the
//! local `User.roles` remains the source of truth.

use ferris_core::secret::SecretValue;
use ferris_core::{Error, Result, ValidationError, Value};

use self::ldap_esc::escape_filter_chars;

#[cfg(feature = "ldap")]
pub mod provider;
#[cfg(feature = "ldap")]
pub mod transport;

fn str_field(doc: &Value, key: &str) -> String {
    doc.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}

fn bool_field(doc: &Value, key: &str, default: bool) -> bool {
    doc.get(key)
        .and_then(|value| match value {
            Value::Bool(flag) => Some(*flag),
            Value::Number(number) => number.as_i64().map(|number| number != 0),
            Value::String(text) => match text.as_str() {
                "1" | "true" | "yes" => Some(true),
                "0" | "false" | "no" => Some(false),
                _ => None,
            },
            _ => None,
        })
        .unwrap_or(default)
}

fn int_field(doc: &Value, key: &str, default: u64) -> u64 {
    doc.get(key)
        .and_then(|value| match value {
            Value::Number(number) => number.as_i64(),
            Value::String(text) => text.parse::<i64>().ok(),
            _ => None,
        })
        .and_then(|number| u64::try_from(number).ok())
        .unwrap_or(default)
}

/// A typed failure of the directory adapter.
///
/// The variants distinguish the caller-visible cases from infrastructure
/// faults. No variant ever carries the submitted password or the configured
/// bind password: messages name the setting or the protocol operation only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LdapError {
    /// `LDAP Settings` is internally inconsistent; the server refuses to boot
    /// with an enabled but invalid directory.
    InvalidConfig(String),
    /// The server URL is not `ldap://` / `ldaps://`, or has no host.
    InvalidUrl(String),
    /// The TCP/TLS connection could not be established.
    Network(String),
    /// The whole operation exceeded `timeout_seconds`.
    Timeout(u64),
    /// TLS setup failed (bad certificate, unsupported protocol).
    Tls(String),
    /// The directory spoke LDAP but the exchange could not be completed.
    Protocol(String),
    /// The directory refused the credentials or the user does not exist.
    Rejected,
    /// A search matched more than one entry, so binding any of them would be
    /// arbitrary.
    AmbiguousUser(String),
    /// An account is being auto-created without an email address.
    MissingEmail(String),
}

impl std::fmt::Display for LdapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidConfig(message) => write!(f, "invalid LDAP configuration: {message}"),
            Self::InvalidUrl(url) => write!(f, "invalid LDAP server URL: {url}"),
            Self::Network(message) => write!(f, "LDAP connection failed: {message}"),
            Self::Timeout(seconds) => {
                write!(f, "LDAP operation timed out after {seconds} second(s)")
            }
            Self::Tls(message) => write!(f, "LDAP TLS failed: {message}"),
            Self::Protocol(message) => write!(f, "LDAP protocol error: {message}"),
            Self::Rejected => write!(f, "LDAP rejected the credentials"),
            Self::AmbiguousUser(filter) => {
                write!(f, "LDAP search matched more than one user for {filter}")
            }
            Self::MissingEmail(user) => {
                write!(f, "LDAP user {user} has no email for auto-creation")
            }
        }
    }
}

impl std::error::Error for LdapError {}

impl From<LdapError> for Error {
    fn from(error: LdapError) -> Self {
        // The directory is an authentication dependency, not malformed request
        // input. `AuthError::Directory` keeps that class distinct (and its
        // text is written by this crate, never by the LDAP server).
        Self::Auth(ferris_core::AuthError::Directory(error.to_string()))
    }
}

impl From<ValidationError> for LdapError {
    fn from(error: ValidationError) -> Self {
        Self::InvalidConfig(error.to_string())
    }
}

/// The settings the directory needs, derived from the `LDAP Settings` Single.
///
/// `bind_password` is a [`SecretValue`] and the manual [`std::fmt::Debug`]
/// redacts it, so a configuration that reaches a log or an error message cannot
/// publish the service-account credential.
// Four independent policy switches read directly from `LDAP Settings`
// (`enabled`, `start_tls`, `allow_local_fallback`, `auto_create_user`); folding
// them into enums would make the stored Check fields harder to map, not safer.
#[allow(clippy::struct_excessive_bools)]
pub struct LdapConfig {
    pub server_url: String,
    /// The DN template bound for a user (`{0}`/`{username}`), or the service
    /// account DN used to search when it has no placeholder.
    pub bind_dn: String,
    /// Password for the service account in `bind_dn`; unused when `bind_dn` is
    /// a per-user template (the submitted password is used instead).
    pub bind_password: Option<SecretValue>,
    pub base_dn: String,
    pub user_search_filter: String,
    pub username_attribute: String,
    pub email_attribute: String,
    pub first_name_attribute: String,
    pub last_name_attribute: String,
    pub default_role: Option<String>,
    pub enabled: bool,
    /// Issue the StartTLS extended operation on an `ldap://` connection.
    pub start_tls: bool,
    pub timeout_seconds: u64,
    /// Allow the local password after a failed directory attempt. Default
    /// `false`: fail closed.
    pub allow_local_fallback: bool,
    /// Create the local `User` on the first successful bind.
    pub auto_create_user: bool,
}

impl std::fmt::Debug for LdapConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LdapConfig")
            .field("server_url", &self.server_url)
            .field("bind_dn", &self.bind_dn)
            .field(
                "bind_password",
                &self.bind_password.as_ref().map(|_| "<redacted>"),
            )
            .field("base_dn", &self.base_dn)
            .field("user_search_filter", &self.user_search_filter)
            .field("username_attribute", &self.username_attribute)
            .field("email_attribute", &self.email_attribute)
            .field("first_name_attribute", &self.first_name_attribute)
            .field("last_name_attribute", &self.last_name_attribute)
            .field("default_role", &self.default_role)
            .field("enabled", &self.enabled)
            .field("start_tls", &self.start_tls)
            .field("timeout_seconds", &self.timeout_seconds)
            .field("allow_local_fallback", &self.allow_local_fallback)
            .field("auto_create_user", &self.auto_create_user)
            .finish()
    }
}

impl LdapConfig {
    /// Whether the Settings row enables a usable directory.
    #[must_use]
    pub const fn is_enabled(&self) -> bool {
        self.enabled && !self.server_url.is_empty() && !self.base_dn.is_empty()
    }

    /// Whether `bind_dn` is a per-user template rather than a service account.
    #[must_use]
    pub fn binds_as_user(&self) -> bool {
        self.bind_dn.contains("{0}") || self.bind_dn.contains("{username}")
    }

    /// The password of the service account, when one is configured.
    #[must_use]
    pub fn bind_password(&self) -> Option<&str> {
        self.bind_password.as_ref().map(SecretValue::expose)
    }

    /// The DN to bind as for `username`: the configured `bind_dn` template with
    /// `{0}` / `{username}` substituted.
    ///
    /// The `{…}` sequences are template placeholders for `String::replace`,
    /// not `format` arguments (`clippy::literal_string_with_formatting_args`).
    #[must_use]
    #[allow(clippy::literal_string_with_formatting_args)]
    pub fn user_dn(&self, username: &str) -> String {
        self.bind_dn
            .replace("{0}", username)
            .replace("{username}", username)
    }

    /// The subtree to search for `username` (the configured `base_dn`, with the
    /// same template substitutions so a per-user subtree can be configured).
    ///
    /// The `{…}` sequences are template placeholders for `String::replace`,
    /// not `format` arguments (`clippy::literal_string_with_formatting_args`).
    #[must_use]
    #[allow(clippy::literal_string_with_formatting_args)]
    pub fn search_base(&self, username: &str) -> String {
        self.base_dn
            .replace("{0}", username)
            .replace("{username}", username)
    }

    /// The directory filter to find `username`: the configured template (or a
    /// `(username_attribute=username)` default), with the username RFC 4515
    /// escaped and substituted for `{0}` / `{username}` / `{uid}`.
    ///
    /// The `{…}` sequences are template placeholders for `String::replace`,
    /// not `format` arguments (`clippy::literal_string_with_formatting_args`).
    #[must_use]
    #[allow(clippy::literal_string_with_formatting_args)]
    pub fn user_filter(&self, username: &str) -> String {
        let escaped = escape_filter_chars(username);
        let attr = if self.username_attribute.is_empty() {
            "uid"
        } else {
            &self.username_attribute
        };
        if self.user_search_filter.is_empty() {
            format!("({attr}={escaped})")
        } else {
            self.user_search_filter
                .replace("{0}", &escaped)
                .replace("{username}", &escaped)
                .replace("{uid}", &escaped)
                .replace("{attribute}", attr)
        }
    }

    /// Validate an enabled configuration before the server starts serving.
    ///
    /// # Errors
    ///
    /// Returns [`LdapError::InvalidConfig`]/[`LdapError::InvalidUrl`] naming the
    /// setting that would make a bind unsafe or ambiguous. A disabled row is
    /// always valid: the runtime simply never installs the provider.
    pub fn validate(&self) -> std::result::Result<(), LdapError> {
        if !self.enabled {
            return Ok(());
        }
        let scheme = self
            .server_url
            .split_once("://")
            .map(|(scheme, _)| scheme)
            .ok_or_else(|| LdapError::InvalidUrl(self.server_url.clone()))?;
        if scheme != "ldap" && scheme != "ldaps" {
            return Err(LdapError::InvalidUrl(self.server_url.clone()));
        }
        let host = self
            .server_url
            .split_once("://")
            .map(|(_, rest)| rest)
            .and_then(|rest| rest.split('/').next())
            .unwrap_or_default();
        if host.trim().is_empty() {
            return Err(LdapError::InvalidUrl(self.server_url.clone()));
        }
        if self.base_dn.trim().is_empty() {
            return Err(LdapError::InvalidConfig("base_dn is required".to_string()));
        }
        if self.bind_dn.trim().is_empty() {
            return Err(LdapError::InvalidConfig("bind_dn is required".to_string()));
        }
        if !self.binds_as_user() && self.bind_password().is_none_or(str::is_empty) {
            return Err(LdapError::InvalidConfig(
                "bind_password is required when bind_dn is a service account".to_string(),
            ));
        }
        if self.start_tls && scheme == "ldaps" {
            return Err(LdapError::InvalidConfig(
                "start_tls cannot be combined with an ldaps:// URL".to_string(),
            ));
        }
        if !(self.user_search_filter.is_empty()
            || self.user_search_filter.contains("{0}")
            || self.user_search_filter.contains("{username}")
            || self.user_search_filter.contains("{uid}"))
        {
            return Err(LdapError::InvalidConfig(
                "user_search_filter must contain {0}, {username} or {uid}".to_string(),
            ));
        }
        if self.timeout_seconds == 0 || self.timeout_seconds > 300 {
            return Err(LdapError::InvalidConfig(
                "timeout_seconds must be between 1 and 300".to_string(),
            ));
        }
        Ok(())
    }
}

/// The identity a successful bind/search produced, ready to become a Ferris
/// user (the provider maps these onto a `User`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LdapIdentity {
    /// The username as the directory knows it (usually the bind DN or `uid`).
    pub user: String,
    pub email: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    /// Roles to grant on **creation**, from `default_role`. An existing account
    /// keeps its local roles.
    pub roles: Vec<String>,
}

impl LdapIdentity {
    /// The directory's full name, when it returned either name component.
    #[must_use]
    pub fn full_name(&self) -> Option<String> {
        let first = self.first_name.as_deref().unwrap_or("").trim();
        let last = self.last_name.as_deref().unwrap_or("").trim();
        match (first.is_empty(), last.is_empty()) {
            (false, false) => Some(format!("{first} {last}")),
            (false, true) => Some(first.to_string()),
            (true, false) => Some(last.to_string()),
            (true, true) => None,
        }
    }
}

/// The directory transport seam: a host over an `ldap3` client (or any LDAP
/// driver) authenticates `username`/`password` and returns the mapped identity.
#[async_trait::async_trait]
pub trait LdapConnector: Send + Sync {
    /// Bind with the user DN derived from `config` and, when the server asks
    /// for it, search for the user's attributes.
    ///
    /// # Errors
    ///
    /// Returns [`LdapError::Rejected`] for wrong credentials and a typed
    /// infrastructure variant otherwise. The submitted password is never part
    /// of an error.
    async fn authenticate(
        &self,
        config: &LdapConfig,
        username: &str,
        password: &str,
    ) -> std::result::Result<LdapIdentity, LdapError>;
}

/// Build the [`LdapConfig`] from an `LDAP Settings` Single row.
///
/// Returns `None` when the row is empty/missing (the runtime just skips LDAP
/// then); the row's own `enabled` flag is carried into the config so
/// [`LdapConfig::is_enabled`] still decides. `bind_password` is absent here: a
/// caller that needs the service credential uses [`load_config`], which reads
/// the field through the `Secret` store.
#[must_use]
pub fn config_from_settings(settings: &Value) -> Option<LdapConfig> {
    let obj = settings.as_object()?;
    if obj.is_empty() {
        return None;
    }
    let enabled = bool_field(settings, "enabled", false);
    let server_url = str_field(settings, "ldap_server_url");
    if !enabled && server_url.is_empty() {
        return None;
    }
    let default_role = {
        let role = str_field(settings, "default_role");
        (!role.is_empty()).then_some(role)
    };
    Some(LdapConfig {
        server_url,
        bind_dn: str_field(settings, "bind_dn"),
        bind_password: None,
        base_dn: str_field(settings, "base_dn"),
        user_search_filter: str_field(settings, "user_search_filter"),
        username_attribute: str_field(settings, "username_attribute"),
        email_attribute: str_field(settings, "user_email_attribute"),
        first_name_attribute: str_field(settings, "first_name_attribute"),
        last_name_attribute: str_field(settings, "last_name_attribute"),
        default_role,
        enabled,
        start_tls: bool_field(settings, "start_tls", false),
        timeout_seconds: int_field(settings, "timeout_seconds", 10),
        allow_local_fallback: bool_field(settings, "allow_local_fallback", false),
        auto_create_user: bool_field(settings, "auto_create_user", true),
    })
}

/// Read and validate the `LDAP Settings` Single, including the decrypted
/// service-account password.
///
/// # Errors
///
/// Returns `Ok(None)` when the row is missing or disabled (the caller installs
/// no provider). An enabled row that fails [`LdapConfig::validate`] is
/// `Err`: booting with a directory that cannot be used would silently leave
/// the local password as the only way in.
pub async fn load_config(state: &super::state::IntegrationsContext) -> Result<Option<LdapConfig>> {
    let meta = ferris_schema::get_doctype(super::names::LDAP_SETTINGS);
    let ctx = state.ctx(super::names::LDAP_SETTINGS, meta.as_deref());
    let engine = state.engine();
    // The boot sequence materialises every Single before this runs, so a read
    // failure is infrastructure, not "not configured". Returning it refuses
    // boot instead of silently leaving the local password as the only way in.
    let settings = engine.get_single(&ctx).await?;
    let Some(mut config) = config_from_settings(&settings) else {
        return Ok(None);
    };
    if !config.enabled {
        return Ok(None);
    }
    let mut secrets =
        super::store::single_secrets(state, super::names::LDAP_SETTINGS, &["bind_password"])
            .await?;
    config.bind_password = secrets.remove("bind_password");
    config.validate()?;
    Ok(Some(config))
}

/// Apply a connector to a settings row: the one-call form hosts use.
///
/// # Errors
///
/// Returns `Err` when the Settings do not configure an enabled directory or
/// the credentials are blank, and propagates the connector's own errors.
pub async fn authenticate(
    connector: &dyn LdapConnector,
    settings: &Value,
    username: &str,
    password: &str,
) -> Result<LdapIdentity> {
    let Some(config) = config_from_settings(settings) else {
        return Err(Error::Validation(ValidationError::Invalid(
            "LDAP is not configured".to_string(),
        )));
    };
    if !config.is_enabled() {
        return Err(Error::Validation(ValidationError::Invalid(
            "LDAP is disabled".to_string(),
        )));
    }
    if username.is_empty() || password.is_empty() {
        return Err(Error::Validation(ValidationError::Invalid(
            "LDAP username and password are required".to_string(),
        )));
    }
    Ok(connector.authenticate(&config, username, password).await?)
}

#[cfg(test)]
mod tests;

/// RFC 4515 filtering helper, kept in its own module so both this file and the
/// transport can reuse it without pulling in the whole adapter.
mod ldap_esc {
    /// Escape a filter assertion value per RFC 4515: `*`, `(`, `)`, `\` and
    /// NUL become their `\XX` hex forms.
    #[must_use]
    pub fn escape_filter_chars(input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        for byte in input.bytes() {
            match byte {
                b'*' => out.push_str("\\2a"),
                b'(' => out.push_str("\\28"),
                b')' => out.push_str("\\29"),
                b'\\' => out.push_str("\\5c"),
                0 => out.push_str("\\00"),
                _ => out.push(char::from(byte)),
            }
        }
        out
    }
}
