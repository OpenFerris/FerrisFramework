//! Operation-scoped host context: the ambient user, the certificate marker,
//! the engine context derived from them, and the in-app notifications written
//! as the service principal.
//!
//! A verified client certificate is **not** a global service authorization.
//! The request boundary (`plugin::exports`) resolves it to a fail-closed
//! service principal — `cert:<fingerprint>`, no roles — and binds that as the
//! ambient user, so the engine still evaluates `DocPerm`/`Everyone` against an
//! ordinary identity. A certificate that carries neither a fingerprint nor a
//! CN produces no identity at all and the engine default-denies. Granting a
//! device access is an operator decision: map its fingerprint (or CN) to a
//! `User` or a role, exactly like any other principal.

use super::RealHostApi;
use crate::host::{ExecutionContext, RequestContext, UserContext};
use anyhow::Result;
use ferris_auth::user::User;
use ferris_document::engine::EngineContext;
use ferris_schema::DoctypeMeta;

impl RealHostApi {
    /// The host user behind the current operation (plugin ambient identity).
    pub(super) fn current_user(&self) -> Option<User> {
        self.current_user.lock().clone()
    }

    /// Whether the current operation arrived over a verified client certificate
    /// and carried no session.
    ///
    /// This is a **diagnostic marker**, never an authorization input: the
    /// service identity is resolved and bound at the boundary, and the engine
    /// only ever sees [`EngineContext::user`]. It lets [`Self::ctx`] warn when a
    /// certificate carried no usable identity instead of failing silently.
    pub(super) fn certificate_service(&self) -> bool {
        *self.certificate_service.lock()
    }

    /// Resolve verified client-certificate facts to the fail-closed service
    /// principal its operations run as.
    ///
    /// A certificate authenticates a **device**, not a user, and a device is
    /// not an administrator. The principal is `User`-shaped so the engine can
    /// evaluate its ordinary policy (`DocPerm`, `Everyone`, owner rules), but
    /// it carries **no roles**: unless the operator maps the certificate to a
    /// user or grants a role, every unpermitted doctype read/write is denied.
    ///
    /// The id is stable for the certificate's lifetime — `cert:<fingerprint>`,
    /// or `cert:<CN>` when the transport reported no fingerprint — so reconnects
    /// keep the same identity and a renewed certificate gets a new one. `None`
    /// means the certificate carried neither fact: no identity is fabricated
    /// and the engine default-denies.
    #[must_use]
    pub(crate) fn certificate_service_user(
        fingerprint: &str,
        common_name: Option<&str>,
    ) -> Option<User> {
        let fingerprint = fingerprint.trim();
        let common_name = common_name.map_or("", str::trim);
        let material = if fingerprint.is_empty() {
            common_name
        } else {
            fingerprint
        };
        if material.is_empty() {
            return None;
        }
        let id = format!("cert:{material}");
        let mut user = User::system_user(
            format!("{material}@certificate.local"),
            format!("Client certificate {material}"),
        );
        // `User::system_user` mints a random UUID; the certificate facts are
        // the identity, so replace it with the stable derived id.
        user.id = id;
        // Explicit and load-bearing: a certificate grants no role. The check
        // falls through to the doctype policy instead of a blanket allow.
        user.roles.clear();
        Some(user)
    }

    /// Create `EngineContext` with the current user context.
    ///
    /// Authorization is decided solely by `ctx.user`: the boundary binds the
    /// device's service principal (see
    /// [`Self::certificate_service_user`]) and this function never opts into
    /// `allow_anonymous`. A certificate operation that reaches here without a
    /// user identifies nothing, so the engine's default-deny is the correct
    /// outcome; the marker only makes that visible in the log.
    pub(super) fn ctx(&self, doctype: &str) -> EngineContext<'_> {
        let mut ctx = EngineContext::new(doctype, "");
        ctx.user = self.current_user();
        if ctx.user.is_none() && self.certificate_service() {
            tracing::warn!(
                doctype,
                "certificate operation without a device identity (no fingerprint or CN); \
                 the engine will deny"
            );
        }
        ctx
    }

    /// [`Self::ctx`] carrying the registered declaration of `doctype`.
    ///
    /// The engine needs the metadata to recognize a **Virtual `DocType`** (it
    /// has no `tab…` shape to read, so without it the engine would query an
    /// empty table instead of calling the provider — audit A9) and to apply
    /// field level read policy to the rows the provider answers. `meta` is the
    /// registry handle and must outlive the context, which every caller gets by
    /// declaring the lookup before the context.
    pub(super) fn doc_context<'a>(
        &'a self,
        doctype: &str,
        meta: Option<&'a DoctypeMeta>,
    ) -> EngineContext<'a> {
        let mut ctx = self.ctx(doctype);
        if let Some(meta) = meta {
            // The declaration is authoritative for naming, exactly as the REST
            // store's `context` does: without this the host kept the implicit
            // "series if any, else UUID" resolution and a `naming_type: field`
            // DocType created by a guest ignored its `naming_field`. The series
            // travels too, or a declared `naming_series` would resolve to
            // `Series` with an empty pattern and fall back to a UUID.
            ctx.naming_series.clone_from(&meta.naming_series);
            ctx.naming_type = meta.effective_naming_type();
            ctx.naming_field.clone_from(&meta.naming_field);
        }
        ctx.meta = meta;
        ctx
    }

    /// The user as plugins see it. Anonymous means an honest guest — never a
    /// fabricated administrator.
    pub(super) fn to_user_context(user: Option<User>) -> UserContext {
        if let Some(user) = user {
            UserContext {
                name: user.id,
                email: user.email,
                roles: user.roles,
            }
        } else {
            let guest = User::guest();
            UserContext {
                name: guest.id,
                email: guest.email,
                roles: guest.roles,
            }
        }
    }

    // -- execution context and log ------------------------------------------

    /// The deployment defaults merged with the current request's facts.
    ///
    /// The site is always the host's configured tenant: a caller header cannot
    /// rename it. Locale and timezone fall back to the defaults when the
    /// request did not carry a usable value, and the request id is exactly the
    /// inbound one (or `None` off an HTTP request).
    pub(super) async fn execution_context(&self) -> Result<ExecutionContext> {
        let base = self.context.lock().clone();
        let request = self.request_context.lock().clone();
        Ok(ExecutionContext {
            site: base.site,
            locale: request.locale.unwrap_or(base.locale),
            timezone: request.timezone.unwrap_or(base.timezone),
            request_id: request.request_id,
            job_id: request.job_id,
        })
    }

    /// Write the guest's line through the host's tracing subscriber.
    pub(super) fn log(&self, app: &str, level: &str, message: &str) -> Result<()> {
        crate::host::log::write(app, level, message)
    }

    /// Bind the request-scoped facts for the operation about to run.
    pub(super) fn set_request_context(&self, context: Option<RequestContext>) {
        *self.request_context.lock() = context.unwrap_or_default();
    }

    /// The service principal plugin-side in-app notifications are written as —
    /// the `System Manager` twin of the API layer's `panel::service_user`.
    /// A plugin send is a platform action, not the (anonymous, permission-less)
    /// guest's: the engine's `Create` check on `Notification` refuses
    /// `User::guest()`, and pre-authz that silently dropped every in-app
    /// notification the contract reported as delivered (§C2).
    pub(super) fn notification_service_user() -> User {
        let mut user = User::system_user("system@ferris.local".to_string(), "System".to_string());
        user.roles = vec!["System Manager".to_string()];
        user
    }

    /// In-app notification: a `Notification` document owned by the recipient,
    /// exactly as the Desk feed reads it. Best-effort: a bare plugin host
    /// without the engine still logs and moves on.
    pub(super) fn notify_in_app(&self, to: &str, title: &str, message: &str) {
        let result = crate::setup::block_on(self.notify_in_app_async(to, title, message));
        if let Err(e) = result {
            tracing::warn!(to, error = %e, "in-app notification not persisted");
        }
    }

    pub(super) async fn notify_in_app_async(
        &self,
        to: &str,
        title: &str,
        message: &str,
    ) -> Result<()> {
        push_in_app_notification(self.engine.db(), to, title, message).await?;
        Ok(())
    }
}

/// Raise an in-app notification for `to` through the API's producer.
///
/// The payload, the service identity and the fan-out are the panel's: this crate
/// only supplies the recipient and the text. Keeping one producer is what makes
/// a plugin notification and a login notification render identically, and it is
/// why `ferris-wasm` depends on `ferris-api` for this one call.
pub(super) async fn push_in_app_notification(
    pool: &ferris_db::Db,
    to: &str,
    title: &str,
    message: &str,
) -> ferris_core::Result<()> {
    ferris_api::panel::push_notification(pool, to, title, message, "/").await
}

#[cfg(test)]
mod tests {
    use super::RealHostApi;
    use ferris_core::permissions::{Permission, Resource, check_permission};
    use ferris_document::engine::EngineContext;

    /// A verified certificate binds a service principal, never the global
    /// `allow_anonymous` bypass: with no role it cannot read or write a doctype
    /// that has no `DocPerm`, which is exactly what the engine sees.
    #[test]
    fn certificate_without_session_binds_a_fail_closed_service_principal() {
        let user = RealHostApi::certificate_service_user("deadbeef", Some("SOLMEC-001"))
            .expect("a fingerprint yields a service identity");
        assert_eq!(
            user.id, "cert:deadbeef",
            "the id is derived from the certificate"
        );
        assert!(user.roles.is_empty(), "a certificate must not carry roles");

        let mut ctx = EngineContext::new("Equipo", "");
        ctx.user = Some(user.clone());
        assert!(
            !ctx.allow_anonymous,
            "certificate mode must not enable the global anonymous bypass"
        );
        assert!(
            ctx.user.is_some(),
            "the context carries the device principal, not `None`"
        );

        let resource = Resource::new("Equipo", "H7-1");
        assert!(
            !check_permission(&user, &resource, Permission::Read),
            "a role-less device cannot read a doctype without a DocPerm"
        );
        assert!(
            !check_permission(&user, &resource, Permission::Write),
            "a role-less device cannot write a doctype without a DocPerm"
        );
    }

    /// The CN is the only fallback when the transport reported no fingerprint;
    /// the id stays stable across reconnects for the same certificate.
    #[test]
    fn certificate_without_fingerprint_falls_back_to_the_common_name() {
        let user = RealHostApi::certificate_service_user("", Some("SOLMEC-001"))
            .expect("a CN yields a service identity");
        assert_eq!(user.id, "cert:SOLMEC-001");
        assert!(user.roles.is_empty());
    }

    /// Nothing to derive means nothing to authorize: no identity is fabricated
    /// and the engine default-denies the request.
    #[test]
    fn certificate_without_fingerprint_or_cn_binds_no_identity() {
        assert!(RealHostApi::certificate_service_user("", None).is_none());
        assert!(
            RealHostApi::certificate_service_user("   ", Some("   ")).is_none(),
            "blank facts are not an identity"
        );
    }

    /// A guest-triggered notification is produced **once**, through the panel's
    /// producer: one stored `Notification` row, addressed to the recipient.
    #[tokio::test]
    async fn a_guest_notification_is_stored_once_by_the_panel_producer() {
        use ferris_db::Stmt;

        let db = ferris_db::memory_db().await.expect("in-memory db");
        ferris_schema::register_doctype(ferris_api::doctypes::notification_meta());

        super::push_in_app_notification(&db, "guest@example.com", "Hello", "World")
            .await
            .expect("the panel producer stores the notification");

        let count = rows(&db).await;
        assert_eq!(count, 1, "one call must produce exactly one row");

        let row = db
            .fetch_one(&Stmt::new(
                "SELECT \"user\", title FROM tabNotification",
                vec![],
            ))
            .await
            .expect("the stored row is readable");
        assert_eq!(row.opt_str("user").as_deref(), Some("guest@example.com"));
        assert_eq!(row.opt_str("title").as_deref(), Some("Hello"));

        // A second call is a second notification, not a duplicate of the first.
        super::push_in_app_notification(&db, "guest@example.com", "Again", "World")
            .await
            .expect("stored");
        assert_eq!(rows(&db).await, 2);
    }

    async fn rows(db: &ferris_db::Db) -> i64 {
        use ferris_db::Stmt;
        db.fetch_one(&Stmt::new(
            "SELECT COUNT(*) AS total FROM tabNotification",
            vec![],
        ))
        .await
        .expect("count")
        .opt_i64("total")
        .unwrap_or_default()
    }
}
