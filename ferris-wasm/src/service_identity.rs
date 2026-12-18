//! The service principal an app runs background work as.
//!
//! An app's cron jobs and its jobs enqueued without an authenticated caller run
//! as `app:<name>`, not as a framework administrator and not as `Guest`. The
//! identity has exactly the roles the **operator** approved for it in
//! `grants.toml`; `plugin.toml` only *requests* them. A requested role that the
//! operator did not approve fails the boot (and `ferris app install` /
//! `ferris site install-app`) naming the app and the role, instead of silently
//! narrowing the identity.
//!
//! The user is `UserType::SystemUser` because it acts without a login, but it
//! carries no implicit `System Manager`: every document read or write is still
//! decided by the engine against the approved roles.

use std::path::Path;

use ferris_auth::User;
use ferris_auth::user::UserType;

use crate::trust::{self, GrantSet, TrustError};

/// The prefix every app service identity id carries (`app:<name>`).
pub const SERVICE_USER_PREFIX: &str = "app:";

/// The service identity of one app.
#[derive(Debug, Clone)]
pub struct ServiceIdentity {
    pub app: String,
    pub roles: Vec<String>,
    pub user: User,
}

impl ServiceIdentity {
    /// Resolve the identity an installed app's world requests and approves.
    ///
    /// `world` is the directory the guest mounts at `/world`: `plugins/<app>/`
    /// in the flat layout or a site, and `apps/<app>/world/` in the catalogue.
    /// Its `grants.toml` is the operator's approval; its `plugin.toml` (or the
    /// catalogue manifest beside a `world/` directory) is the request.
    ///
    /// # Errors
    ///
    /// [`TrustError::ServiceRoleNotApproved`] when a requested role is missing
    /// from the approval (the message names the app and the role), plus the
    /// trust parse/read errors of [`trust::service_roles_in`] and
    /// [`GrantSet::load`].
    pub fn from_world(app: &str, world: &Path) -> Result<Self, TrustError> {
        let requested = trust::service_roles_in(world)?.unwrap_or_default();
        let grants = GrantSet::load(&world.join(trust::GRANTS_FILE))?;
        if let Some(role) = grants.missing_roles(&requested).into_iter().next() {
            return Err(TrustError::ServiceRoleNotApproved {
                app: app.to_string(),
                role,
            });
        }
        let mut roles = grants.service_roles;
        roles.sort();
        roles.dedup();
        let user = service_user(app, &roles);
        Ok(Self {
            app: app.to_string(),
            roles,
            user,
        })
    }
}

/// The id of `app`'s service principal (`app:<name>`).
#[must_use]
pub fn service_user_id(app: &str) -> String {
    format!("{SERVICE_USER_PREFIX}{app}")
}

/// Build the service principal for `app` with exactly `roles`.
///
/// No role is added here: an app with no approved roles gets a `SystemUser`
/// with an empty role list, which the engine default-denies on every `DocType`
/// that requires one.
#[must_use]
pub fn service_user(app: &str, roles: &[String]) -> User {
    let id = service_user_id(app);
    let mut user = User::system_user(format!("{id}@ferris.local"), app.to_string());
    user.id = id;
    user.user_type = UserType::SystemUser;
    user.roles = roles.to_vec();
    user
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ferris-service-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |duration| duration.as_nanos())
        ));
        std::fs::create_dir_all(&dir).expect("scratch");
        dir
    }

    fn write_manifest(world: &Path, roles: &[&str]) {
        let list = roles
            .iter()
            .map(|role| format!("\"{role}\""))
            .collect::<Vec<_>>()
            .join(", ");
        std::fs::write(
            world.join(trust::PLUGIN_MANIFEST),
            format!("name = \"crm\"\nversion = \"1.0.0\"\nservice_roles = [{list}]\n"),
        )
        .expect("manifest");
    }

    fn approve(world: &Path, roles: &[&str]) {
        GrantSet::new(
            Vec::new(),
            Vec::new(),
            Vec::new(),
            roles.iter().map(|role| (*role).to_string()).collect(),
        )
        .save(&world.join(trust::GRANTS_FILE))
        .expect("grants");
    }

    /// The approved roles become the identity; the id is the stable `app:<name>`
    /// and nothing is added implicitly.
    #[test]
    fn an_app_identity_carries_exactly_the_approved_roles() {
        let world = scratch("approved");
        write_manifest(&world, &["Support", "Sales"]);
        approve(&world, &["Sales", "Support"]);
        let identity = ServiceIdentity::from_world("crm", &world).expect("identity");
        assert_eq!(identity.user.id, "app:crm");
        assert_eq!(identity.user.user_type, UserType::SystemUser);
        assert_eq!(
            identity.user.roles,
            vec!["Sales".to_string(), "Support".to_string()]
        );
        assert!(
            !identity
                .user
                .roles
                .iter()
                .any(|role| role == "System Manager")
        );
        let _ = std::fs::remove_dir_all(&world);
    }

    /// A request the operator did not approve fails, naming the app and role.
    #[test]
    fn an_unapproved_requested_role_fails_loudly() {
        let world = scratch("unapproved");
        write_manifest(&world, &["Sales", "Support"]);
        approve(&world, &["Sales"]);
        let error = ServiceIdentity::from_world("crm", &world).expect_err("must fail");
        let message = error.to_string();
        assert!(message.contains("crm"), "{message}");
        assert!(message.contains("Support"), "{message}");
        let _ = std::fs::remove_dir_all(&world);
    }

    /// An older install with no `plugin.toml` requests nothing; its approved
    /// roles still form the identity, so a newly approved role works without a
    /// second file.
    #[test]
    fn a_world_without_a_manifest_uses_the_approved_roles() {
        let world = scratch("legacy");
        approve(&world, &["Support"]);
        let identity = ServiceIdentity::from_world("crm", &world).expect("identity");
        assert_eq!(identity.user.id, "app:crm");
        assert_eq!(identity.user.roles, vec!["Support".to_string()]);
        let _ = std::fs::remove_dir_all(&world);
    }
}
