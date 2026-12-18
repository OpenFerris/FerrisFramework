use ferris_core::secret::SecretValue;

use super::*;

fn settings() -> Value {
    Value::from_json(serde_json::json!({
        "enabled": true,
        "ldap_server_url": "ldap://directory.example:389",
        "bind_dn": "cn={0},ou=people,dc=example,dc=com",
        "base_dn": "dc=example,dc=com",
        "user_search_filter": "(&(objectClass=person)({attribute}={username}))",
        "username_attribute": "uid",
        "user_email_attribute": "mail",
        "first_name_attribute": "givenName",
        "last_name_attribute": "sn",
        "default_role": "LDAP User",
        "start_tls": false,
        "timeout_seconds": 10,
        "allow_local_fallback": false,
        "auto_create_user": true,
    }))
}

#[test]
fn config_derives_dn_base_and_filter() {
    let config = config_from_settings(&settings()).expect("config");
    assert!(config.is_enabled());
    assert_eq!(config.user_dn("ada"), "cn=ada,ou=people,dc=example,dc=com");
    assert_eq!(config.search_base("ada"), "dc=example,dc=com");
    assert_eq!(
        config.user_filter("ada"),
        "(&(objectClass=person)(uid=ada))"
    );
    assert_eq!(config.default_role.as_deref(), Some("LDAP User"));
    assert!(!config.allow_local_fallback);
    assert!(config.auto_create_user);
}

#[test]
fn filter_escapes_rfc4515_specials() {
    let config = config_from_settings(&settings()).expect("config");
    // `*`, `(`, `)` and `\` must be escaped inside a filter value.
    assert_eq!(
        config.user_filter("a*(b)"),
        "(&(objectClass=person)(uid=a\\2a\\28b\\29))"
    );
}

#[test]
fn missing_settings_row_is_not_configured() {
    assert!(config_from_settings(&Value::from_json(serde_json::json!({}))).is_none());
    // A disabled Settings row is still a config, just unusable.
    let mut row = settings();
    row.set("enabled".into(), Value::from(false));
    let config = config_from_settings(&row);
    assert!(config.is_some());
    assert!(!config.unwrap().is_enabled());
}

#[test]
fn invalid_urls_and_incomplete_configs_are_rejected() {
    let mut row = settings();
    row.set(
        "ldap_server_url".into(),
        Value::from("http://directory.example"),
    );
    let config = config_from_settings(&row).expect("config");
    assert!(matches!(config.validate(), Err(LdapError::InvalidUrl(_))));

    let mut row = settings();
    row.set("base_dn".into(), Value::from(""));
    let config = config_from_settings(&row).expect("config");
    assert!(matches!(
        config.validate(),
        Err(LdapError::InvalidConfig(message)) if message.contains("base_dn")
    ));

    let mut row = settings();
    row.set("timeout_seconds".into(), Value::from(0_i64));
    let config = config_from_settings(&row).expect("config");
    assert!(matches!(
        config.validate(),
        Err(LdapError::InvalidConfig(_))
    ));

    let mut row = settings();
    row.set(
        "ldap_server_url".into(),
        Value::from("ldaps://directory.example:636"),
    );
    row.set("start_tls".into(), Value::from(true));
    let config = config_from_settings(&row).expect("config");
    assert!(matches!(
        config.validate(),
        Err(LdapError::InvalidConfig(_))
    ));
}

#[test]
fn a_service_bind_requires_its_password() {
    let mut row = settings();
    row.set(
        "bind_dn".into(),
        Value::from("cn=service,dc=example,dc=com"),
    );
    let mut config = config_from_settings(&row).expect("config");
    assert!(matches!(
        config.validate(),
        Err(LdapError::InvalidConfig(message)) if message.contains("bind_password")
    ));
    config.bind_password = Some(SecretValue::new("service-password"));
    assert!(config.validate().is_ok());
}

#[test]
fn debug_never_prints_the_bind_password() {
    let mut config = config_from_settings(&settings()).expect("config");
    config.bind_password = Some(SecretValue::new("s3cret-bind-password"));
    let debug = format!("{config:?}");
    assert!(debug.contains("bind_password"));
    assert!(!debug.contains("s3cret-bind-password"), "{debug}");
}

struct RecordingConnector(std::sync::Mutex<Vec<(String, String, String)>>);

#[async_trait::async_trait]
impl LdapConnector for RecordingConnector {
    async fn authenticate(
        &self,
        config: &LdapConfig,
        username: &str,
        password: &str,
    ) -> std::result::Result<LdapIdentity, LdapError> {
        self.0.lock().unwrap().push((
            config.user_dn(username),
            config.user_filter(username),
            password.to_string(),
        ));
        Ok(LdapIdentity {
            user: username.to_string(),
            email: Some("ada@example.com".to_string()),
            first_name: Some("Ada".to_string()),
            last_name: Some("Lovelace".to_string()),
            roles: config.default_role.clone().into_iter().collect(),
        })
    }
}

#[tokio::test]
async fn authenticate_helper_binds_with_the_derived_dn_and_filter() {
    let connector = RecordingConnector(std::sync::Mutex::new(Vec::new()));
    let identity = authenticate(&connector, &settings(), "ada", "hunter2")
        .await
        .expect("authenticated");
    assert_eq!(identity.user, "ada");
    assert_eq!(identity.email.as_deref(), Some("ada@example.com"));
    assert_eq!(identity.full_name().as_deref(), Some("Ada Lovelace"));
    let calls = connector.0.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "cn=ada,ou=people,dc=example,dc=com");
    assert_eq!(calls[0].1, "(&(objectClass=person)(uid=ada))");
    assert_eq!(calls[0].2, "hunter2");
}
