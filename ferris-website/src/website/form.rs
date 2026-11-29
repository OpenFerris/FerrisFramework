//! Web forms: a raw HTML page plus the minimal submission entry point.
//!
//! A `Web Form` is not rendered from metadata. `html`, `css` and `javascript`
//! are served as authored (see [`render_raw_document`]), and the page's own
//! JavaScript either posts to the route or calls `/api/resource` with the
//! session. The server only exposes the `POST`: it accepts a JSON or
//! form-urlencoded body, refuses engine-owned columns, and creates **one**
//! document in the form's `doc_type`.
//!
//! The anonymous path stays narrow on purpose. A guest is allowed only when the
//! form opts in with `allow_guest`, does not require login, and targets one of
//! [`PUBLIC_SUBMISSION_DOCTYPES`]; everything else needs a session, and the
//! engine then applies the target `DocType`'s own permissions.
//!
//! [`render_raw_document`]: super::page::render_raw_document

use ferris_api::DocStore;
use ferris_core::{AuthError, Error, Result, User, ValidationError, Value};
use ferris_db::Db;

use super::page::{render_raw_document, stored_flag};

/// `DocType`s an anonymous form may write to.
///
/// Public capture only. A form can never turn into an unauthenticated write
/// endpoint for `User`, `Role`, `Server Script` or any other table: those need
/// a session and the target's permissions.
pub const PUBLIC_SUBMISSION_DOCTYPES: [&str; 2] = ["Lead", "Contact"];

/// A public form: a stored page and the `DocType` its POST writes to.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WebForm {
    pub name: String,
    /// Route the form is published at, normalised (`/contact`).
    pub route: String,
    pub doctype: String,
    /// Raw HTML document served at the route.
    #[serde(default)]
    pub html: String,
    /// Raw JavaScript injected into the document as a nonce'd script.
    #[serde(default)]
    pub javascript: String,
    /// Raw CSS injected into the document's head.
    #[serde(default)]
    pub css: String,
    /// The form requires a signed-in caller.
    #[serde(default)]
    pub require_login: bool,
    /// Explicit opt-in for anonymous submissions to a public capture `DocType`.
    #[serde(default)]
    pub allow_guest: bool,
    /// Whether the row is published. The resolver already refuses a draft.
    #[serde(default)]
    pub published: bool,
}

impl WebForm {
    pub fn new(name: impl Into<String>, doctype: impl Into<String>) -> Self {
        let name = name.into();
        Self {
            route: format!("/{}", name.to_lowercase().replace(' ', "-")),
            name,
            doctype: doctype.into(),
            html: String::new(),
            javascript: String::new(),
            css: String::new(),
            require_login: false,
            allow_guest: false,
            published: false,
        }
    }

    /// Build the public form a stored `Web Form` row describes.
    ///
    /// `None` for a draft, or for a row without a route or a target `DocType`:
    /// a form must have a URL and somewhere to write, and neither can be
    /// invented.
    #[must_use]
    pub fn from_value(value: &Value) -> Option<Self> {
        if !stored_flag(value.get("published")) {
            return None;
        }
        let route = value.get("route").and_then(Value::as_str)?.trim();
        let doctype = value.get("doc_type").and_then(Value::as_str)?.trim();
        if route.is_empty() || doctype.is_empty() {
            return None;
        }
        let name = value
            .get("title")
            .and_then(Value::as_str)
            .filter(|title| !title.trim().is_empty())
            .unwrap_or(route);
        let text = |field: &str| {
            value
                .get(field)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        let mut form = Self::new(name, doctype);
        form.route = super::normalize_route(route);
        form.html = text("html");
        form.css = text("css");
        form.javascript = text("javascript");
        form.require_login = stored_flag(value.get("login_required"));
        form.allow_guest = stored_flag(value.get("allow_guest"));
        form.published = true;
        Some(form)
    }

    /// The complete raw document served on `GET`.
    #[must_use]
    pub fn render_raw(&self, nonce: &str) -> String {
        render_raw_document(&self.html, &self.css, &self.javascript, nonce)
    }

    /// Whether an anonymous caller may write for this form.
    ///
    /// The row must opt in with `allow_guest`, must not require login, and must
    /// target one of [`PUBLIC_SUBMISSION_DOCTYPES`]. The target allowlist is a
    /// deliberate second gate: the opt-in alone is not permission to write to an
    /// arbitrary table anonymously.
    #[must_use]
    pub fn allows_guest(&self) -> bool {
        !self.require_login
            && self.allow_guest
            && PUBLIC_SUBMISSION_DOCTYPES
                .iter()
                .any(|doctype| doctype.eq_ignore_ascii_case(&self.doctype))
    }

    /// Whether the caller may submit at all.
    ///
    /// A signed-in caller is authorized by the engine, as any REST write. A
    /// sessionless request needs [`Self::allows_guest`]; a published route is
    /// never enough by itself.
    #[must_use]
    pub fn can_submit(&self, user: Option<&User>) -> bool {
        user.is_some() || self.allows_guest()
    }

    /// Drop engine-owned keys from a submission.
    ///
    /// The target `DocType`'s fields are the only accepted keys; `name`,
    /// `docstatus` and every [`ferris_document::SYSTEM_FIELDS`] entry belong to
    /// the engine. Rejecting them (rather than silently dropping them) makes the
    /// contract explicit to the site's JavaScript.
    ///
    /// # Errors
    ///
    /// A validation error when the body is not an object or names an
    /// engine-owned column.
    #[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
    pub fn clean_submission(&self, submission: &Value) -> Result<Value> {
        let Value::Object(input) = submission else {
            return Err(Error::Validation(ValidationError::Invalid(
                "the submission must be a JSON object".to_string(),
            )));
        };
        let mut cleaned = ferris_core::Map::new();
        for (key, value) in input {
            if is_system_field(key) {
                return Err(Error::Validation(ValidationError::InvalidValue {
                    field: key.clone(),
                    message: "engine-owned columns are not accepted".to_string(),
                }));
            }
            cleaned.insert(key.clone(), value.clone());
        }
        Ok(Value::Object(cleaned))
    }

    /// Create the document the form describes.
    ///
    /// A session caller goes through [`DocStore`] as that user, so the engine
    /// applies the same permissions a REST create would. A guest is only
    /// reachable after [`Self::allows_guest`] says so, and writes through an
    /// `allow_anonymous` context: that is the explicit opt-in the `Web Form`
    /// represents, not a relaxation of the REST path.
    ///
    /// # Errors
    ///
    /// `Auth(InvalidCredentials)` when the caller may not submit, a validation
    /// error for an engine-owned column or a malformed body, the engine's
    /// authorization error when the session caller may not create the target
    /// document, and its storage/metadata error while writing.
    #[allow(clippy::result_large_err, clippy::large_futures)]
    // `Error` is the crate-wide type; the future is one engine write.
    pub async fn submit(
        &self,
        pool: &Db,
        user: Option<&User>,
        submission: &Value,
    ) -> Result<Value> {
        if !self.can_submit(user) {
            return Err(Error::Auth(AuthError::InvalidCredentials));
        }
        let cleaned = self.clean_submission(submission)?;
        match user {
            Some(user) => {
                ferris_document::with_user(
                    Some(user.clone()),
                    DocStore::create(pool, &self.doctype, cleaned),
                )
                .await
            }
            None => create_as_guest(pool, &self.doctype, cleaned).await,
        }
    }
}

/// Insert through the engine with the explicit anonymous opt-in a public form
/// carries. No ambient user is set, so the context says exactly who is writing.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn create_as_guest(pool: &Db, doctype: &str, data: Value) -> Result<Value> {
    let meta = ferris_api::effective_meta(pool, doctype).await?;
    let series = meta
        .as_ref()
        .map(|meta| meta.naming_series.clone())
        .unwrap_or_default();
    let mut context = ferris_document::EngineContext::new(doctype, series).allow_anonymous(true);
    if let Some(meta) = &meta {
        context = context.with_meta(meta);
    }
    ferris_document::DocumentEngine::new(pool.clone())
        .create(&context, data)
        .await
}

/// Fieldnames the engine owns; a public form never writes them.
fn is_system_field(fieldname: &str) -> bool {
    matches!(fieldname, "name" | "docstatus") || ferris_document::SYSTEM_FIELDS.contains(&fieldname)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::literal_string_with_formatting_args, clippy::large_futures)]

    use super::*;

    fn form(doctype: &str) -> WebForm {
        let mut form = WebForm::new("Contact", doctype);
        form.allow_guest = true;
        form
    }

    #[test]
    fn a_form_without_an_html_document_is_wrapped() {
        let html = render_raw_document("<p>Hola</p>", "body{color:red}", "console.log(1)", "abc");
        assert!(html.starts_with("<!doctype html><html><head>"));
        assert!(html.contains("<style>body{color:red}</style>"));
        assert!(html.contains("<script nonce=\"abc\">console.log(1)</script>"));
        assert!(html.contains("<p>Hola</p>"));
        assert!(html.ends_with("</body></html>"));
    }

    #[test]
    fn a_full_document_keeps_its_structure_and_every_script_gets_the_nonce() {
        let source = "<!doctype html><html><head><title>T</title></head>\
                      <body><script>one()</script><script src=\"/app.js\"></script>\
                      <p>x</p></body></html>";
        let html = render_raw_document(source, "p{color:red}", "two()", "n-1");
        assert!(html.starts_with("<!doctype html><html><head><title>T</title>"));
        assert!(html.contains("<style>p{color:red}</style></head>"));
        assert!(html.contains("<script nonce=\"n-1\">one()</script>"));
        assert!(html.contains("<script nonce=\"n-1\" src=\"/app.js\"></script>"));
        assert!(html.contains("<script nonce=\"n-1\">two()</script></body>"));
        assert!(!html.contains("<script>one()"));
    }

    #[test]
    fn a_script_that_already_has_a_nonce_is_not_stamped_twice() {
        let html = render_raw_document(
            "<html><head></head><body><script nonce=\"keep\">x()</script></body></html>",
            "",
            "",
            "fresh",
        );
        assert!(html.contains("<script nonce=\"keep\">x()</script>"));
        assert!(!html.contains("nonce=\"fresh\" nonce"));
        assert!(!html.contains("nonce=\"keep\" nonce"));
    }

    #[test]
    fn the_page_is_served_without_sanitising_it() {
        // Admin-authored code is the point; the CSP, not an allowlist, is the
        // control. `onclick` stays in the markup and is blocked by the policy.
        let html = render_raw_document(
            "<html><body><button onclick=\"go()\">x</button>\
             <script>go()</script></body></html>",
            "",
            "",
            "n",
        );
        assert!(html.contains("onclick=\"go()\""));
        assert!(html.contains("<script nonce=\"n\">go()</script>"));
    }

    #[test]
    fn a_guest_is_limited_to_public_capture_doctypes() {
        assert!(form("Lead").allows_guest());
        assert!(form("Contact").allows_guest());
        for closed in ["User", "Role", "Server Script", "ToDo"] {
            assert!(
                !form(closed).allows_guest(),
                "{closed} must require a session"
            );
        }
        let mut login_only = form("Lead");
        login_only.require_login = true;
        assert!(!login_only.allows_guest());

        let mut opted_out = form("Lead");
        opted_out.allow_guest = false;
        assert!(!opted_out.allows_guest());
    }

    #[test]
    fn engine_owned_columns_are_refused() {
        let form = form("Lead");
        for key in ["owner", "name", "docstatus", "creation", "modified", "idx"] {
            let submission = ferris_core::value!({ key: "x", "email": "a@example.com" });
            assert!(
                form.clean_submission(&submission).is_err(),
                "{key} must be rejected"
            );
        }
        let cleaned = form
            .clean_submission(&ferris_core::value!({
                "email": "a@example.com",
                "first_name": "Ada",
            }))
            .expect("target fields pass");
        assert_eq!(
            cleaned.get("email").and_then(Value::as_str),
            Some("a@example.com")
        );
    }

    #[test]
    fn an_unpublished_or_incomplete_row_is_not_public() {
        let draft = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Lead",
            "published": false,
        });
        assert!(WebForm::from_value(&draft).is_none());
        let routeless = ferris_core::value!({
            "route": "",
            "doc_type": "Lead",
            "published": true,
        });
        assert!(WebForm::from_value(&routeless).is_none());
        let published = ferris_core::value!({
            "route": "/Contact/",
            "title": "Contact",
            "doc_type": "Lead",
            "published": true,
            "allow_guest": true,
            "html": "<p>Hi</p>",
        });
        let form = WebForm::from_value(&published).expect("published form resolves");
        assert_eq!(form.route, "/contact");
        assert!(form.allows_guest());
    }

    const PROBE: &str = "Raw Form Probe";

    fn probe_meta() -> ferris_schema::DoctypeMeta {
        use ferris_schema::{DoctypeMeta, FieldMeta, RolePermission};
        DoctypeMeta::new(PROBE, "Website")
            .title_field("title")
            .field(FieldMeta::data("title").label("Title").required())
            .field(FieldMeta::data("note").label("Note"))
            .permission(
                RolePermission::new("System Manager")
                    .read()
                    .create()
                    .write(),
            )
    }

    fn manager() -> User {
        let mut user = User::system_user("form@probe.test".to_string(), "Form".to_string());
        user.roles = vec![ferris_core::permissions::SYSTEM_MANAGER_ROLE.to_string()];
        user
    }

    #[tokio::test]
    async fn a_signed_in_submission_creates_the_target_document() {
        ferris_schema::register_doctype(probe_meta());
        let pool = ferris_db::memory_db().await.expect("memory db");
        let user = manager();
        let form = form(PROBE);
        let created = form
            .submit(
                &pool,
                Some(&user),
                &ferris_core::value!({ "title": "Hello", "note": "n" }),
            )
            .await
            .expect("the document is created");
        assert_eq!(created.get("title").and_then(Value::as_str), Some("Hello"));
        assert!(created.get("name").and_then(Value::as_str).is_some());
    }

    #[tokio::test]
    async fn a_guest_cannot_write_to_a_non_public_target() {
        let pool = ferris_db::memory_db().await.expect("memory db");
        let form = form("User");
        let error = form
            .submit(
                &pool,
                None,
                &ferris_core::value!({ "email": "a@example.com" }),
            )
            .await
            .expect_err("anonymous writes to User are refused");
        assert!(matches!(error, Error::Auth(AuthError::InvalidCredentials)));
    }

    /// A public capture target a guest may write to. The engine's anonymous
    /// context is the explicit opt-in `allow_guest` represents.
    #[tokio::test]
    async fn a_guest_submission_to_a_public_capture_target_is_created() {
        use ferris_schema::{DoctypeMeta, FieldMeta};
        ferris_schema::register_doctype(
            DoctypeMeta::new("Lead", "CRM")
                .title_field("email")
                .field(FieldMeta::data("email").label("Email"))
                .field(FieldMeta::data("first_name").label("First Name")),
        );
        let pool = ferris_db::memory_db().await.expect("memory db");
        let created = form("Lead")
            .submit(
                &pool,
                None,
                &ferris_core::value!({
                    "email": "guest@example.com",
                    "first_name": "Ada",
                }),
            )
            .await
            .expect("the guest document is created");
        assert_eq!(
            created.get("email").and_then(Value::as_str),
            Some("guest@example.com")
        );
    }

    #[tokio::test]
    async fn a_closed_form_refuses_a_guest_before_writing() {
        let pool = ferris_db::memory_db().await.expect("memory db");
        let mut form = form("Lead");
        form.allow_guest = false;
        let error = form
            .submit(
                &pool,
                None,
                &ferris_core::value!({ "email": "a@example.com" }),
            )
            .await
            .expect_err("a guest is refused");
        assert!(matches!(error, Error::Auth(AuthError::InvalidCredentials)));
    }
}
