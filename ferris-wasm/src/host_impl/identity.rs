//! `naming` and `session` interfaces of [`HostApi`](crate::host::HostApi), plus
//! the ambient identity the operation runs as.

use super::RealHostApi;
use crate::host::UserContext;
use anyhow::Result;
use ferris_auth::permissions::{Resource, check_permission};
use ferris_auth::user::User;
use ferris_document::engine::EngineContext;
use ferris_document::naming::NamingSeriesStore;

impl RealHostApi {
    // -- identity -----------------------------------------------------------

    pub(super) async fn naming_next(&self, series: &str) -> Result<String> {
        Ok(NamingSeriesStore::next(&self.pool, series).await?)
    }

    pub(super) async fn session_current(&self) -> Result<UserContext> {
        Ok(Self::to_user_context(self.current_user()))
    }

    pub(super) async fn session_can(
        &self,
        doctype: &str,
        action: &str,
        name: Option<&str>,
    ) -> Result<bool> {
        // The engine default-denies an operation with no `ctx.user`; `Guest` is
        // a *user*, not the absence of one. `can` must answer the same question
        // `data.get`/`data.list` answer, so an anonymous call is `false` even
        // when a `Guest`/`Everyone` row would admit the `User::guest()` id.
        let Some(user) = self.current_user() else {
            return Ok(false);
        };
        // Resolve the effective metadata once: it carries the declared `Link`
        // fields a `User Permission` needs, and the system read below must see
        // those columns instead of the system-only shape.
        let meta = ferris_schema::effective_meta(&self.pool, doctype).await?;
        let Ok(action_enum) = action.parse::<ferris_auth::permissions::Permission>() else {
            // A name outside the built-in rights is a **custom permission
            // type** (`Permission Type`): resolve it against the same
            // effective `Custom DocPerm` rows the Desk renders.
            let owner = match name {
                Some(row_name) => match self
                    .system_row_owner(doctype, meta.as_ref(), row_name)
                    .await?
                {
                    Some(owner) => Some(owner),
                    None => return Ok(false),
                },
                None => None,
            };
            return Ok(ferris_schema::has_custom_permission_on(
                &self.pool,
                &user,
                doctype,
                owner.as_deref(),
                action,
            )
            .await?);
        };

        if let Some(row_name) = name {
            // A named check goes through the engine's own authorization path,
            // including document shares, explicit denies and per-row
            // `User Permission` predicates. Re-implementing that here is what
            // let `can` say yes while `get` denied the same row.
            let ctx = self.doc_context(doctype, meta.as_ref());
            return match self.engine.get_for(&ctx, row_name, action_enum).await {
                Ok(_) => Ok(true),
                Err(error) => {
                    let denied = matches!(
                        &error,
                        ferris_core::Error::Authz(ferris_core::AuthzError::PermissionDenied { .. })
                    ) || matches!(
                        &error,
                        ferris_core::Error::Document(ferris_core::DocumentError::NotFound { .. })
                    );
                    if denied { Ok(false) } else { Err(error.into()) }
                }
            };
        }

        // No row named: the DocType-wide question (`can` it act on any row?).
        // The same `check_permission` predicate the engine uses, with the same
        // principal. A `User Permission` narrows rows, not the right to ask.
        Ok(check_permission(
            &user,
            &Resource::new(doctype, "*"),
            action_enum,
        ))
    }

    /// The stored owner of `row_name`, read as the host's notification service
    /// principal. `Ok(None)` means the row does not exist; the caller answers a
    /// verdict, never an existence oracle.
    async fn system_row_owner(
        &self,
        doctype: &str,
        meta: Option<&ferris_schema::DoctypeMeta>,
        row_name: &str,
    ) -> Result<Option<String>> {
        let mut system = EngineContext::new(doctype, "");
        system.meta = meta;
        system.user = Some(Self::notification_service_user());
        match self.engine.get(&system, row_name).await {
            Ok(value) => Ok(Some(
                value
                    .get("owner")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            )),
            Err(ferris_core::Error::Document(ferris_core::DocumentError::NotFound { .. })) => {
                Ok(None)
            }
            Err(error) => Err(error.into()),
        }
    }

    pub(super) async fn session_can_many(
        &self,
        checks: &[(String, String, Option<String>)],
    ) -> Result<Vec<bool>> {
        // Reuses the single-check path (including its row-owner resolution);
        // the win is one boundary crossing for a whole list render, not a
        // different policy.
        let mut out = Vec::with_capacity(checks.len());
        for (doctype, action, name) in checks {
            out.push(self.session_can(doctype, action, name.as_deref()).await?);
        }
        Ok(out)
    }

    // -- identity attachment ------------------------------------------------

    pub(super) fn set_current_user(&self, user: Option<User>) {
        *self.current_user.lock() = user;
    }

    pub(super) fn set_certificate_service(&self, active: bool) {
        *self.certificate_service.lock() = active;
    }
}
