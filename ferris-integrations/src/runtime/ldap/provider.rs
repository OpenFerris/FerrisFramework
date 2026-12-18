//! The login provider that maps an LDAP identity onto a local `User`.
//!
//! The transport proves the password; this layer owns the local consequences:
//!
//! * an account that exists is refreshed only in `email` and `full_name`;
//! * an account that does not exist is created from the directory when
//!   `auto_create_user` is on, with `default_role` and nothing else;
//! * `User.roles` is never overwritten from directory data, so LDAP cannot
//!   become a role-granting bypass;
//! * a disabled local account stays disabled and cannot be resurrected by a
//!   successful directory bind.

use std::sync::Arc;

use ferris_auth::login::{ExternalLogin, ExternalLoginProvider};
use ferris_auth::{UserStore, UserType};
use ferris_core::Result;

use super::{LdapConfig, LdapConnector, LdapError, LdapIdentity, load_config, transport};
use crate::runtime::state::IntegrationsContext;

/// The host-installed LDAP login provider.
pub struct LdapLoginProvider {
    config: LdapConfig,
    store: UserStore,
    connector: Arc<dyn LdapConnector>,
}

impl LdapLoginProvider {
    /// Build a provider over an already validated configuration.
    #[must_use]
    pub fn new(config: LdapConfig, store: UserStore) -> Self {
        Self {
            config,
            store,
            connector: Arc::new(transport::Ldap3Connector),
        }
    }

    /// Replace the transport (a test drives a fake connector this way).
    #[must_use]
    pub fn with_connector(mut self, connector: Arc<dyn LdapConnector>) -> Self {
        self.connector = connector;
        self
    }

    /// Read, decrypt and validate `LDAP Settings`.
    ///
    /// `Ok(None)` means the row is missing or disabled, in which case the
    /// server installs no provider and `/api/auth/login` never touches LDAP.
    ///
    /// # Errors
    ///
    /// An enabled but invalid configuration is an error: booting would leave
    /// the local password as an unintended fallback.
    pub async fn from_context(state: &IntegrationsContext) -> Result<Option<Self>> {
        let Some(config) = load_config(state).await? else {
            return Ok(None);
        };
        Ok(Some(Self {
            config,
            store: UserStore::new(state.db.clone()),
            connector: Arc::new(transport::Ldap3Connector),
        }))
    }

    async fn resolve(&self, identity: LdapIdentity) -> Result<ExternalLogin> {
        let email = identity
            .email
            .as_deref()
            .map(str::trim)
            .filter(|email| !email.is_empty())
            .map(str::to_string);
        let login = email.as_deref().unwrap_or(&identity.user);
        let mut existing = self.store.find_by_login(login).await?;
        if existing.is_none() && login != identity.user {
            existing = self.store.find_by_login(&identity.user).await?;
        }

        let Some(existing) = existing else {
            return self.create(identity, email.as_deref()).await;
        };
        if !existing.enabled {
            return Ok(ExternalLogin::Rejected);
        }
        let full_name = identity
            .full_name()
            .unwrap_or_else(|| existing.full_name.clone());
        self.store
            .sync_external_profile(
                &existing.id,
                email.as_deref().unwrap_or(&existing.email),
                &full_name,
            )
            .await?;
        // Read it back so the session sees the refreshed row and roles.
        let refreshed = self
            .store
            .find_by_id(&existing.id)
            .await?
            .ok_or_else(|| LdapError::Protocol("the user vanished during login".to_string()))?;
        Ok(ExternalLogin::Authenticated(refreshed))
    }

    async fn create(&self, identity: LdapIdentity, email: Option<&str>) -> Result<ExternalLogin> {
        if !self.config.auto_create_user {
            tracing::warn!(
                user = %identity.user,
                "LDAP authenticated a user that has no local account and auto_create_user is off"
            );
            return Ok(ExternalLogin::Rejected);
        }
        let email = email.or_else(|| {
            identity
                .user
                .contains('@')
                .then_some(identity.user.as_str())
        });
        let Some(email) = email else {
            return Err(LdapError::MissingEmail(identity.user).into());
        };
        let full_name = identity
            .full_name()
            .unwrap_or_else(|| identity.user.clone());
        let username = (!identity.user.contains('@')).then_some(identity.user.as_str());
        let account = self
            .store
            .create_external(
                email,
                &full_name,
                username,
                UserType::SystemUser,
                &identity.roles,
            )
            .await?;
        Ok(ExternalLogin::Authenticated(account))
    }
}

#[async_trait::async_trait]
impl ExternalLoginProvider for LdapLoginProvider {
    async fn authenticate(&self, username: &str, password: &str) -> Result<ExternalLogin> {
        if username.trim().is_empty() || password.is_empty() {
            return Ok(ExternalLogin::Rejected);
        }
        match self
            .connector
            .authenticate(&self.config, username, password)
            .await
        {
            Ok(identity) => self.resolve(identity).await,
            Err(LdapError::Rejected) => Ok(ExternalLogin::Rejected),
            Err(error) => Err(error.into()),
        }
    }

    fn allow_local_fallback(&self) -> bool {
        self.config.allow_local_fallback
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use ferris_auth::login::ExternalLogin;
    use ferris_core::secret::SecretValue;

    use super::*;

    #[derive(Default)]
    struct FakeConnector {
        identity: Mutex<Option<LdapIdentity>>,
        calls: Mutex<Vec<String>>,
    }

    #[async_trait::async_trait]
    impl LdapConnector for FakeConnector {
        async fn authenticate(
            &self,
            _config: &LdapConfig,
            username: &str,
            _password: &str,
        ) -> std::result::Result<LdapIdentity, LdapError> {
            self.calls.lock().unwrap().push(username.to_string());
            Ok(self
                .identity
                .lock()
                .unwrap()
                .clone()
                .expect("a test identity"))
        }
    }

    fn config(auto_create_user: bool) -> LdapConfig {
        LdapConfig {
            server_url: "ldap://directory.example".to_string(),
            bind_dn: "uid={0},dc=example,dc=com".to_string(),
            bind_password: None::<SecretValue>,
            base_dn: "dc=example,dc=com".to_string(),
            user_search_filter: String::new(),
            username_attribute: "uid".to_string(),
            email_attribute: "mail".to_string(),
            first_name_attribute: "givenName".to_string(),
            last_name_attribute: "sn".to_string(),
            default_role: Some("LDAP User".to_string()),
            enabled: true,
            start_tls: false,
            timeout_seconds: 5,
            allow_local_fallback: false,
            auto_create_user,
        }
    }

    fn identity() -> LdapIdentity {
        LdapIdentity {
            user: "ada".to_string(),
            email: Some("ada@example.com".to_string()),
            first_name: Some("Ada".to_string()),
            last_name: Some("Lovelace".to_string()),
            roles: vec!["LDAP User".to_string()],
        }
    }

    async fn store() -> UserStore {
        let pool = ferris_db::memory_db().await.expect("memory db");
        let store = UserStore::new(pool);
        store.init().await.expect("init");
        store
    }

    #[tokio::test]
    async fn a_new_directory_user_is_created_with_the_default_role() {
        let store = store().await;
        let connector = Arc::new(FakeConnector {
            identity: Mutex::new(Some(identity())),
            calls: Mutex::new(Vec::new()),
        });
        let provider =
            LdapLoginProvider::new(config(true), store.clone()).with_connector(connector.clone());
        let ExternalLogin::Authenticated(account) = provider
            .authenticate("ada", "password")
            .await
            .expect("login")
        else {
            panic!("expected an authenticated account");
        };
        assert_eq!(account.email, "ada@example.com");
        assert_eq!(account.full_name, "Ada Lovelace");
        assert!(account.roles.iter().any(|role| role == "LDAP User"));
        assert_eq!(connector.calls.lock().unwrap().as_slice(), ["ada"]);
    }

    #[tokio::test]
    async fn an_existing_account_keeps_its_local_roles() {
        let store = store().await;
        let existing = store
            .create_external(
                "ada@example.com",
                "Ada",
                Some("ada"),
                UserType::SystemUser,
                &["Operator".to_string()],
            )
            .await
            .expect("seed");
        let mut directory = identity();
        directory.first_name = Some("Augusta".to_string());
        directory.roles = vec!["LDAP Admin".to_string()];
        let provider = LdapLoginProvider::new(config(true), store.clone()).with_connector(
            Arc::new(FakeConnector {
                identity: Mutex::new(Some(directory)),
                calls: Mutex::new(Vec::new()),
            }),
        );
        let ExternalLogin::Authenticated(account) = provider
            .authenticate("ada", "password")
            .await
            .expect("login")
        else {
            panic!("expected an authenticated account");
        };
        assert_eq!(account.id, existing.id);
        assert_eq!(account.full_name, "Augusta Lovelace");
        assert!(
            account.roles.iter().any(|role| role == "Operator"),
            "the local role survives: {:?}",
            account.roles
        );
        assert!(
            !account.roles.iter().any(|role| role == "LDAP Admin"),
            "directory roles never overwrite local roles: {:?}",
            account.roles
        );
    }

    #[tokio::test]
    async fn auto_creation_can_be_disabled() {
        let store = store().await;
        let provider = LdapLoginProvider::new(config(false), store.clone()).with_connector(
            Arc::new(FakeConnector {
                identity: Mutex::new(Some(identity())),
                calls: Mutex::new(Vec::new()),
            }),
        );
        assert!(matches!(
            provider
                .authenticate("ada", "password")
                .await
                .expect("login"),
            ExternalLogin::Rejected
        ));
        assert!(
            store
                .find_by_login("ada@example.com")
                .await
                .unwrap()
                .is_none()
        );
    }
}
