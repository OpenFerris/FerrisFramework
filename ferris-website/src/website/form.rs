//! Web forms: the public field/form models, the submission validator and the
//! server-rendered form the host serves.
//!
//! A form's inputs are the `Web Form Field` child rows when the editor declared
//! them (selection, order, label and `reqd`), and the target `DocType`'s
//! editable fields otherwise. There is no template engine: the markup is built
//! here from that resolved list, with every value escaped. That keeps the public
//! surface a first-class artifact of the form model instead of a client-only
//! page, and it makes the GET/POST pair testable without a browser.
//!
//! The anonymous write path is gated by [`WebForm::allows_guest`] before the
//! engine's `allow_anonymous` context is ever constructed: a published route is
//! not, by itself, permission to write.

use std::collections::HashMap;
use std::fmt::Write as _;

use ferris_core::i18n::Locale;
use ferris_core::{AuthzError, Error, I18n, Result, User, ValidationError, Value};
use ferris_db::Db;
use ferris_web_shared::html::escape_html;

use super::page::stored_flag;
use super::settings::SiteSettings;

/// A field on a public web form.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WebFormField {
    pub fieldname: String,
    pub label: String,
    pub fieldtype: String,
    pub reqd: bool,
    /// Options of a `Select` field, one per line in the metadata.
    #[serde(default)]
    pub options: Vec<String>,
    /// Position in a declared `Web Form Field` child table. Rows are sorted by
    /// this before they become inputs; a derived field keeps `0`.
    #[serde(default)]
    pub idx: i64,
}

impl WebFormField {
    pub fn new(
        fieldname: impl Into<String>,
        label: impl Into<String>,
        fieldtype: impl Into<String>,
    ) -> Self {
        Self {
            fieldname: fieldname.into(),
            label: label.into(),
            fieldtype: fieldtype.into(),
            reqd: false,
            options: Vec::new(),
            idx: 0,
        }
    }

    /// Whether the public form can render and collect this field.
    ///
    /// File uploads need the `ferris-files` write path and its storage rules,
    /// which this surface does not wire yet. A declared upload is shown as a
    /// disabled note and any submitted value is rejected, instead of being
    /// painted as a text input that would silently store a path.
    #[must_use]
    pub fn is_supported(&self) -> bool {
        !UNSUPPORTED_FIELDTYPES.contains(&self.fieldtype.as_str())
    }

    #[must_use]
    pub const fn required(mut self) -> Self {
        self.reqd = true;
        self
    }

    #[must_use]
    pub fn with_options(mut self, options: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.options = options.into_iter().map(Into::into).collect();
        self
    }
}

/// A public form backed by a `DocType` (Frappe `Web Form`).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WebForm {
    pub name: String,
    pub doctype: String,
    /// The effective inputs: the declared `web_form_fields` rows resolved
    /// against the target metadata, or the derived list when there are none.
    pub fields: Vec<WebFormField>,
    /// The declared `Web Form Field` rows, before metadata resolution.
    #[serde(default)]
    pub declared_fields: Vec<WebFormField>,
    pub success_message: String,
    /// Where to redirect the browser after a successful submission. Only a
    /// same-origin path survives [`Self::success_redirect`].
    #[serde(default)]
    pub success_url: String,
    pub require_login: bool,
    /// Explicit opt-in for anonymous submissions.
    #[serde(default)]
    pub allow_guest: bool,
    /// A row stored before `allow_guest` existed: compatibility only, and even
    /// then only for the built-in public `DocType` allowlist.
    #[serde(default)]
    pub legacy_guest: bool,
    /// One submission per caller. `false` rejects the second one.
    #[serde(default)]
    pub allow_multiple: bool,
    /// Whether the portal lets the submitter read and edit their submission.
    #[serde(default)]
    pub allow_edit: bool,
    /// Whether the portal lists the caller's submissions.
    #[serde(default)]
    pub show_list: bool,
    /// Route the form is published at, normalised (`/contact`).
    #[serde(default)]
    pub route: String,
    /// Store front language; empty resolves through English.
    #[serde(default)]
    pub locale: String,
    /// Whether the row is published. The public resolver already refuses a
    /// draft; the portal and the preview need the flag to report it.
    #[serde(default)]
    pub published: bool,
}

/// Fieldtypes that only lay out a form/document and never hold a value.
const LAYOUT_FIELDTYPES: [&str; 9] = [
    "Section Break",
    "Column Break",
    "Tab Break",
    "Heading",
    "HTML",
    "Button",
    "Fold",
    "Table",
    "Table MultiSelect",
];

/// Fieldtypes a public form cannot collect.
///
/// Uploads need the `ferris-files` write path (its size caps, storage backend
/// and per-document attachment rules), which is not wired into this surface.
/// They are never painted as a text input: the field renders as a note and a
/// value sent for it is refused. Child tables are in [`LAYOUT_FIELDTYPES`] and
/// therefore never become a single input either.
const UNSUPPORTED_FIELDTYPES: [&str; 2] = ["Attach", "Attach Image"];

/// `DocType`s a legacy guest form may still write to.
///
/// Before `allow_guest` existed, any published `Web Form` could write to any
/// `DocType` through the engine's anonymous context. That was a bypass: an
/// editor could turn a form into an unauthenticated write endpoint for `User`
/// or `Role`. A row saved before the flag is grandfathered **only** for these
/// public capture `DocType`s; everything else needs the explicit opt-in.
const PUBLIC_SUBMISSION_DOCTYPES: [&str; 2] = ["Lead", "Contact"];

/// Upper bound on the inputs one public form renders.
///
/// A form without declared rows derives its inputs from the target `DocType`'s
/// metadata; a document with sixty columns must not turn into sixty public
/// inputs. Twenty-four covers every ordinary form and keeps the page — and the
/// attack surface — bounded. Declared rows are also capped by this limit so an
/// editor cannot publish an unbounded form.
const MAX_FORM_FIELDS: usize = 24;

impl WebForm {
    pub fn new(
        name: impl Into<String>,
        doctype: impl Into<String>,
        fields: Vec<WebFormField>,
    ) -> Self {
        let name = name.into();
        Self {
            route: format!("/{}", name.to_lowercase().replace(' ', "-")),
            name,
            doctype: doctype.into(),
            fields,
            declared_fields: Vec::new(),
            success_message: String::new(),
            success_url: String::new(),
            require_login: false,
            allow_guest: false,
            legacy_guest: false,
            allow_multiple: false,
            allow_edit: false,
            show_list: false,
            locale: String::new(),
            published: false,
        }
    }

    /// The catalogue and the locale this form renders in.
    fn catalogue(&self) -> (I18n, Locale) {
        (
            I18n::default(),
            Locale::parse(&self.locale).unwrap_or_default(),
        )
    }

    /// Translate one of the form's own messages.
    fn tr(&self, key: &str) -> String {
        let (i18n, locale) = self.catalogue();
        i18n.translate(&locale, key).to_string()
    }

    /// Translate and interpolate one of the form's own messages.
    fn tr_with(&self, key: &str, args: &[(&str, &str)]) -> String {
        let (i18n, locale) = self.catalogue();
        i18n.translate_with(&locale, key, args)
    }

    /// Build the public form a stored `Web Form` row describes.
    ///
    /// `None` for a draft, a row without a route, or a row without a target
    /// `DocType`: a form must have a URL and somewhere to write, and neither can
    /// be invented. The publication rule lives here so the host cannot serve an
    /// unpublished form by reading the row without a filter.
    #[must_use]
    pub fn from_value(value: &Value) -> Option<Self> {
        if !stored_flag(value.get("published")) {
            return None;
        }
        Self::from_stored_row(value)
    }

    /// Build the form a stored row describes **without** the publication gate.
    ///
    /// The portal manages the submissions of a form an editor later unpublished:
    /// the documents still exist and their owner must keep reaching them. The
    /// public resolver keeps calling [`Self::from_value`], which applies the
    /// publication rule; only the authenticated portal uses this entry point.
    #[must_use]
    pub fn from_stored_row(value: &Value) -> Option<Self> {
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
        let mut form = Self::new(name, doctype, Vec::new());
        form.route = super::normalize_route(route);
        form.published = stored_flag(value.get("published"));
        form.require_login = stored_flag(value.get("login_required"));
        form.allow_guest = stored_flag(value.get("allow_guest"));
        // A row saved before the flag existed has no key at all. That is the
        // only case the compatibility allowlist covers: a row that stores `0`
        // opted out.
        form.legacy_guest = value.get("allow_guest").is_none();
        form.allow_multiple = stored_flag(value.get("allow_multiple"));
        form.allow_edit = stored_flag(value.get("allow_edit"));
        form.show_list = stored_flag(value.get("show_list"));
        form.success_url = value
            .get("success_url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if let Some(message) = value
            .get("success_message")
            .and_then(Value::as_str)
            .filter(|message| !message.trim().is_empty())
        {
            form.success_message = message.to_string();
        }
        form.declared_fields = declared_fields_from_value(value);
        Some(form)
    }

    /// Resolve the effective inputs against the target `DocType` metadata.
    ///
    /// With declared `web_form_fields` rows, those select, order, label and mark
    /// the inputs; each one must name a real, visible, writable field of the
    /// target. Without rows the form keeps the historical behaviour: every
    /// editable field of the target, in declaration order, capped by
    /// [`MAX_FORM_FIELDS`].
    ///
    /// A declared field that no longer exists is a configuration error, not a
    /// silently dropped input: the public resolver refuses the form (404), so a
    /// visitor never gets a form that writes fewer fields than its author
    /// published.
    pub fn resolve_fields(mut self, meta: Option<&ferris_schema::DoctypeMeta>) -> Result<Self> {
        if self.declared_fields.is_empty() {
            if let Some(meta) = meta {
                self.fields = derived_fields(meta);
            }
            return Ok(self);
        }
        let Some(meta) = meta else {
            return Err(Error::Validation(ValidationError::Invalid(self.tr_with(
                "components.website.form.missing_doctype",
                &[("doctype", self.doctype.as_str())],
            ))));
        };
        let mut fields = Vec::with_capacity(self.declared_fields.len());
        for declared in &self.declared_fields {
            if LAYOUT_FIELDTYPES.contains(&declared.fieldtype.as_str()) {
                // A layout row is an authoring artefact of the child table, not
                // an input; the form has no section renderer.
                continue;
            }
            let Some(meta_field) = meta
                .fields
                .iter()
                .find(|field| field.fieldname == declared.fieldname)
            else {
                return Err(Error::Validation(ValidationError::InvalidValue {
                    field: declared.fieldname.clone(),
                    message: self.tr_with(
                        "components.website.form.unknown_target_field",
                        &[("doctype", self.doctype.as_str())],
                    ),
                }));
            };
            if meta_field.hidden
                || meta_field.read_only
                || is_system_field(&meta_field.fieldname)
                || LAYOUT_FIELDTYPES.contains(&meta_field.fieldtype.as_str())
            {
                return Err(Error::Validation(ValidationError::InvalidValue {
                    field: declared.fieldname.clone(),
                    message: self.tr_with(
                        "components.website.form.unwritable_target_field",
                        &[("doctype", self.doctype.as_str())],
                    ),
                }));
            }
            let options = if declared.options.is_empty() {
                options_of(meta_field)
            } else {
                declared.options.clone()
            };
            let declared_label = declared.label.trim();
            let label = if declared_label.is_empty() {
                meta_field
                    .label
                    .clone()
                    .filter(|label| !label.trim().is_empty())
                    .unwrap_or_else(|| declared.fieldname.clone())
            } else {
                declared_label.to_string()
            };
            fields.push(WebFormField {
                fieldname: meta_field.fieldname.clone(),
                label,
                // The target metadata owns the type: a child row can select
                // and label a field, never reinterpret an `Int` as text.
                fieldtype: meta_field.fieldtype.clone(),
                // A metadata-mandatory field stays mandatory even when the row
                // forgot to tick `reqd`, otherwise the write fails later with a
                // server error the visitor cannot act on.
                reqd: declared.reqd || meta_field.reqd,
                options,
                idx: declared.idx,
            });
        }
        fields.sort_by_key(|field| field.idx);
        fields.truncate(MAX_FORM_FIELDS);
        self.fields = fields;
        Ok(self)
    }

    /// Populate the inputs from the target `DocType`'s editable fields.
    ///
    /// Kept as the explicit form of [`Self::resolve_fields`] for callers that
    /// already hold the metadata.
    #[must_use]
    pub fn with_fields_from_meta(mut self, meta: &ferris_schema::DoctypeMeta) -> Self {
        self.fields = derived_fields(meta);
        self
    }

    /// Whether an anonymous caller may write for this form.
    ///
    /// Two things must be true, and the engine's `allow_anonymous` is only
    /// reached after this gate:
    ///
    /// * the row carries the explicit `allow_guest` opt-in, or it predates the
    ///   flag and targets a built-in public capture `DocType`;
    /// * the form does not require a login.
    #[must_use]
    pub fn allows_guest(&self) -> bool {
        if self.require_login {
            return false;
        }
        self.allow_guest
            || (self.legacy_guest
                && PUBLIC_SUBMISSION_DOCTYPES
                    .iter()
                    .any(|doctype| doctype.eq_ignore_ascii_case(&self.doctype)))
    }

    /// Whether the caller may submit at all.
    ///
    /// A signed-in caller is authorized by the engine, as any REST write. A
    /// sessionless request needs [`Self::allows_guest`]; it is never enough to
    /// have a published route.
    #[must_use]
    pub fn can_submit(&self, user: Option<&User>) -> bool {
        user.is_some() || self.allows_guest()
    }

    /// The same-origin target of the `303` sent after a successful submission.
    ///
    /// [`success_url`](Self::success_url) is authored by an editor, so it is
    /// never trusted as a redirect: only an absolute path on this origin
    /// survives. `//host`, a scheme, a backslash (browsers normalise it to a
    /// slash) and control characters are refused; `None` keeps the built-in
    /// success page.
    #[must_use]
    pub fn success_redirect(&self) -> Option<String> {
        safe_success_url(&self.success_url)
    }

    /// Turn raw URL-encoded fields into the typed submission [`Self::validate`]
    /// expects. Unchecked checkboxes are absent from a form body, so a `Check`
    /// field is always materialised as a bool — that is what lets a required
    /// acceptance box fail instead of reading as "not sent, therefore ignored".
    #[must_use]
    pub fn submission_from_fields(&self, fields: &HashMap<String, String>) -> Value {
        let mut submission = ferris_core::Map::new();
        for field in &self.fields {
            let raw = fields.get(&field.fieldname).map(String::as_str);
            let value = match field.fieldtype.as_str() {
                "Check" => Value::Bool(raw.is_some_and(truthy_field)),
                "Int" => raw
                    .and_then(|raw| raw.trim().parse::<i64>().ok())
                    .map_or_else(|| string_or_null(raw), |value| Value::Number(value.into())),
                "Float" | "Currency" => raw
                    .and_then(|raw| raw.trim().parse::<f64>().ok())
                    .map_or_else(
                        || string_or_null(raw),
                        |value| {
                            serde_json::Number::from_f64(value)
                                .map_or_else(|| string_or_null(raw), Value::Number)
                        },
                    ),
                _ => string_or_null(raw),
            };
            submission.insert(field.fieldname.clone(), value);
        }
        Value::Object(submission)
    }

    /// Validate and clean a submission: required fields must be present,
    /// unknown fields are rejected, and values are coerced per field type.
    pub fn validate(&self, submission: &ferris_core::Value) -> Result<ferris_core::Value> {
        self.validate_fields(submission, false)
    }

    /// Validate a partial update from the portal.
    ///
    /// Only the keys the caller sent are checked and returned, so an owner can
    /// edit one field without resending the whole document. Mandatory fields are
    /// not re-required here: the stored document already satisfied them, and a
    /// patch that clears one is rejected by the engine's own validation.
    pub fn validate_partial(&self, submission: &ferris_core::Value) -> Result<ferris_core::Value> {
        self.validate_fields(submission, true)
    }

    fn validate_fields(
        &self,
        submission: &ferris_core::Value,
        partial: bool,
    ) -> Result<ferris_core::Value> {
        let ferris_core::Value::Object(input) = submission else {
            return Err(Error::Validation(ValidationError::Invalid(
                self.tr("components.website.form.submission_object"),
            )));
        };

        for key in input.keys() {
            let Some(field) = self.fields.iter().find(|f| &f.fieldname == key) else {
                return Err(Error::Validation(ValidationError::Invalid(self.tr_with(
                    "components.website.form.unknown_field",
                    &[("field", key)],
                ))));
            };
            if !field.is_supported() {
                return Err(Error::Validation(ValidationError::InvalidValue {
                    field: field.label.clone(),
                    message: self.tr("components.website.form.upload_unsupported"),
                }));
            }
        }

        let mut cleaned = ferris_core::Map::new();
        for field in &self.fields {
            let Some(value) = input.get(&field.fieldname).cloned() else {
                // Absent from a partial patch means "leave it as stored".
                if partial {
                    continue;
                }
                if field.reqd && field.is_supported() {
                    return Err(Error::Validation(ValidationError::Required(
                        field.label.clone(),
                    )));
                }
                continue;
            };
            if value.is_null() || value.as_str() == Some("") {
                if field.reqd && !partial {
                    return Err(Error::Validation(ValidationError::Required(
                        field.label.clone(),
                    )));
                }
                if partial {
                    // A patch that clears an optional field must actually clear
                    // it; dropping the key would leave the stored value.
                    cleaned.insert(field.fieldname.clone(), Value::Null);
                }
                continue;
            }
            if !field.is_supported() {
                return Err(Error::Validation(ValidationError::InvalidValue {
                    field: field.label.clone(),
                    message: self.tr("components.website.form.upload_unsupported"),
                }));
            }

            match field.fieldtype.as_str() {
                "Email" => {
                    let text = value.as_str().unwrap_or_default();
                    if !ferris_document::is_valid_email(text) {
                        return Err(Error::Validation(ValidationError::InvalidValue {
                            field: field.label.clone(),
                            message: self.tr("components.website.form.invalid_email"),
                        }));
                    }
                }
                "Int" | "Float" | "Currency" | "Percent" => {
                    if value.as_f64().is_none() {
                        return Err(Error::Validation(ValidationError::InvalidValue {
                            field: field.label.clone(),
                            message: self.tr("components.website.form.invalid_number"),
                        }));
                    }
                }
                "Check" => {
                    let Some(checked) = value.as_bool() else {
                        return Err(Error::Validation(ValidationError::InvalidValue {
                            field: field.label.clone(),
                            message: self.tr("components.website.form.invalid_boolean"),
                        }));
                    };
                    if field.reqd && !checked && !partial {
                        return Err(Error::Validation(ValidationError::Required(
                            field.label.clone(),
                        )));
                    }
                }
                _ => {}
            }
            cleaned.insert(field.fieldname.clone(), value);
        }

        Ok(ferris_core::Value::Object(cleaned))
    }

    /// Create the document the form describes.
    ///
    /// A session caller goes through [`ferris_api::DocStore`] as that user, so
    /// the engine applies the same permissions a REST create would. A guest is
    /// only reachable after [`Self::allows_guest`] says so, and writes through an
    /// `allow_anonymous` context: that is the explicit opt-in `Web Form`
    /// represents, not a relaxation of the REST path.
    ///
    /// `allow_multiple = false` rejects a second submission by the same owner
    /// (signed-in) or the same `Email` value (guest) before anything is written.
    ///
    /// # Errors
    ///
    /// A validation error for the submitted values, a permission error for a
    /// guest form that did not opt in, the engine's authorization error when the
    /// session caller may not create the target document, and its
    /// storage/metadata error while writing.
    #[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
    pub async fn submit(
        &self,
        pool: &Db,
        user: Option<&User>,
        submission: &Value,
    ) -> Result<Value> {
        if !self.can_submit(user) {
            return Err(Error::Authz(AuthzError::PermissionDenied {
                action: "submit".to_string(),
                resource: self.name.clone(),
            }));
        }
        let cleaned = self.validate(submission)?;
        if !self.allow_multiple {
            self.reject_duplicate(pool, user, &cleaned).await?;
        }
        match user {
            Some(user) => {
                ferris_document::with_user(
                    Some(user.clone()),
                    ferris_api::DocStore::create(pool, &self.doctype, cleaned),
                )
                .await
            }
            None => create_as_guest(pool, &self.doctype, cleaned).await,
        }
    }

    /// Refuse a repeated submission when the form allows only one.
    ///
    /// The count is a private `SELECT COUNT(*)`-shaped list with a fixed
    /// filter, run in an anonymous context only to avoid depending on the
    /// caller's `Read` grant (a public form target usually grants `create`, not
    /// `read`). No document is returned: the engine's answer is used solely as
    /// `total`.
    #[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
    async fn reject_duplicate(
        &self,
        pool: &Db,
        user: Option<&User>,
        cleaned: &Value,
    ) -> Result<()> {
        let mut filters = ferris_core::Map::new();
        if let Some(user) = user {
            filters.insert("owner".to_string(), Value::string(user.id.clone()));
        } else if let Some(email) = self.submission_email(cleaned) {
            // The submitted address is the only stable identity a guest has.
            filters.insert(self.email_fieldname(), Value::string(email));
        } else {
            // Nothing identifies a guest repeat: the per-session/IP rate limit
            // is the remaining control (documented on the public endpoint).
            return Ok(());
        }
        let meta = ferris_api::effective_meta(pool, &self.doctype).await?;
        let series = meta
            .as_ref()
            .map(|meta| meta.naming_series.clone())
            .unwrap_or_default();
        let mut context = ferris_document::EngineContext::new(self.doctype.as_str(), series)
            .allow_anonymous(true);
        if let Some(meta) = &meta {
            context = context.with_meta(meta);
        }
        let query = ferris_document::ListQuery {
            filters,
            limit: Some(1),
            ..Default::default()
        };
        let (rows, total) = ferris_document::DocumentEngine::new(pool.clone())
            .list(&context, &query)
            .await?;
        if total > 0 || !rows.is_empty() {
            return Err(Error::Validation(ValidationError::Invalid(
                self.tr("components.website.form.already_submitted"),
            )));
        }
        Ok(())
    }

    /// The field a guest repeat is matched on: the first `Email` input.
    fn email_fieldname(&self) -> String {
        self.fields
            .iter()
            .find(|field| {
                field.fieldtype == "Email"
                    || matches!(field.fieldname.as_str(), "email" | "email_address")
            })
            .map(|field| field.fieldname.clone())
            .unwrap_or_else(|| "email".to_string())
    }

    /// The identity a per-caller rate limit is keyed on.
    ///
    /// A signed-in caller is keyed by account id; a guest by the submitted
    /// `Email` field. A guest form without an e-mail has no stable identity, so
    /// the endpoint's IP bucket is the only limiter (documented there).
    #[must_use]
    pub fn rate_limit_identity(&self, user: Option<&User>, submission: &Value) -> Option<String> {
        user.map(|user| format!("user:{}", user.id)).or_else(|| {
            self.submission_email(submission)
                .map(|email| format!("email:{email}"))
        })
    }

    /// The submitted e-mail, lowercased, when the form collects one.
    fn submission_email(&self, submission: &Value) -> Option<String> {
        self.fields
            .iter()
            .find(|field| {
                field.fieldtype == "Email"
                    || matches!(field.fieldname.as_str(), "email" | "email_address")
            })
            .and_then(|field| submission.get(&field.fieldname))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|email| !email.is_empty())
            .map(str::to_lowercase)
    }

    /// The complete HTML document with the declared fields and labels.
    ///
    /// `csrf_token` is the session's token when there is one; a guest form has
    /// no ambient credential for CSRF to protect, so it omits the hidden field
    /// and the host checks the request origin instead.
    #[must_use]
    pub fn render_html(
        &self,
        action: &str,
        csrf_token: Option<&str>,
        error: Option<&str>,
    ) -> String {
        self.render_page(action, csrf_token, error, &SiteSettings::default())
    }

    /// The same document with the install-wide `Website Settings` chrome.
    #[must_use]
    pub fn render_page(
        &self,
        action: &str,
        csrf_token: Option<&str>,
        error: Option<&str>,
        settings: &SiteSettings,
    ) -> String {
        let mut body = String::new();
        let _ = write!(body, "<h1>{}</h1>", escape_html(&self.name));
        if let Some(error) = error {
            let _ = write!(
                body,
                "<p class=\"error\" role=\"alert\">{}</p>",
                escape_html(error)
            );
        }
        let _ = write!(
            body,
            "<form method=\"post\" action=\"{}\">",
            escape_html(action)
        );
        if let Some(token) = csrf_token {
            let _ = write!(
                body,
                "<input type=\"hidden\" name=\"_csrf\" value=\"{}\">",
                escape_html(token)
            );
        }
        // Honeypot: a hidden field no person fills. A filled one means a bot
        // and the submission is acknowledged without writing anything.
        body.push_str(
            "<div hidden aria-hidden=\"true\"><input type=\"text\" name=\"_website\" \
             tabindex=\"-1\" autocomplete=\"off\"></div>",
        );
        if self.fields.is_empty() {
            let message = self.tr("components.website.form.no_fields");
            let _ = write!(
                body,
                "<p class=\"error\" role=\"alert\">{}</p>",
                escape_html(&message)
            );
        }
        for field in &self.fields {
            body.push_str(&field_html(field));
        }
        let _ = write!(
            body,
            "<button type=\"submit\">{}</button></form>",
            escape_html(&self.tr("components.website.form.submit"))
        );
        let lang = Locale::parse(&self.locale)
            .unwrap_or_default()
            .as_str()
            .to_string();
        settings.render_document(&self.name, &[], &lang, FORM_STYLE, &body)
    }

    /// What the caller sees after a successful submission.
    #[must_use]
    pub fn render_success(&self) -> String {
        self.render_success_page(&SiteSettings::default())
    }

    /// The success document with the install-wide `Website Settings` chrome.
    #[must_use]
    pub fn render_success_page(&self, settings: &SiteSettings) -> String {
        let message = if self.success_message.trim().is_empty() {
            self.tr("components.website.form.success_default")
        } else {
            self.success_message.clone()
        };
        let mut body = format!(
            "<h1>{}</h1><p role=\"status\">{}</p>",
            escape_html(&self.name),
            escape_html(&message)
        );
        if let Some(url) = self.success_redirect() {
            let _ = write!(
                body,
                "<p><a href=\"{}\">{}</a></p>",
                escape_html(&url),
                escape_html(&self.tr("components.website.form.continue"))
            );
        }
        let lang = Locale::parse(&self.locale)
            .unwrap_or_default()
            .as_str()
            .to_string();
        settings.render_document(&self.name, &[], &lang, FORM_STYLE, &body)
    }
}

/// Minimal styling for the standalone form. System colours, like the 404 page:
/// the site has no stylesheet at this layer.
const FORM_STYLE: &str = "body{font-family:system-ui,sans-serif;max-width:36rem;\
     margin:4rem auto;padding:0 1rem;color:CanvasText;background:Canvas}\
     label{display:block;margin-bottom:.25rem}\
     input,select,textarea{width:100%;padding:.4rem;margin-bottom:.75rem}\
     .error{color:FireBrick}\
     .notice{color:GrayText;font-size:.9rem}";

/// Markup for one declared field.
fn field_html(field: &WebFormField) -> String {
    let name = escape_html(&field.fieldname);
    let label = escape_html(&field.label);
    let required = if field.reqd { " required" } else { "" };
    if !field.is_supported() {
        // Never a text box: an upload stored as text would be a path inside the
        // document, not a file, and `ferris-files` owns the write path.
        return format!(
            "<p class=\"notice\" id=\"{name}-unsupported\">{label}: \
             uploads are not available on public forms yet.</p>"
        );
    }
    let control = match field.fieldtype.as_str() {
        "Text" | "Small Text" | "Long Text" | "Text Editor" | "Code" => {
            format!("<textarea id=\"{name}\" name=\"{name}\"{required}></textarea>")
        }
        "Select" => {
            let mut options = String::new();
            for option in &field.options {
                let option = escape_html(option);
                let _ = write!(options, "<option value=\"{option}\">{option}</option>");
            }
            format!("<select id=\"{name}\" name=\"{name}\"{required}>{options}</select>")
        }
        "Check" => {
            format!("<input type=\"checkbox\" id=\"{name}\" name=\"{name}\" value=\"1\"{required}>")
        }
        other => {
            let kind = match other {
                "Email" => "email",
                "Int" | "Float" | "Currency" | "Percent" => "number",
                "Date" => "date",
                "Datetime" => "datetime-local",
                "Password" => "password",
                "Time" => "time",
                "Phone" => "tel",
                "URL" => "url",
                _ => "text",
            };
            let step = if matches!(other, "Float" | "Currency" | "Percent") {
                " step=\"any\""
            } else {
                ""
            };
            format!("<input type=\"{kind}\" id=\"{name}\" name=\"{name}\"{required}{step}>")
        }
    };
    format!("<p><label for=\"{name}\">{label}</label>{control}</p>")
}

/// Whether a stored `success_url` is a same-origin path safe to redirect to.
///
/// The value is authored by an editor but used in a `Location` header, so it is
/// validated on every read, not only when saved: a row written before this
/// check existed must not become an open redirect.
#[must_use]
pub fn safe_success_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    if url.is_empty() || !url.starts_with('/') || url.starts_with("//") {
        return None;
    }
    // A backslash is normalised to `/` by browsers, so `/\evil.test` would be
    // a protocol-relative URL in disguise. Controls, whitespace and the quote/
    // angle characters would corrupt or truncate the `Location` header.
    if url.contains('\\')
        || url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '<' | '>'))
    {
        return None;
    }
    Some(url.to_string())
}

/// The derived field list: every editable, visible field of the target.
///
/// Layout breaks, child tables, system columns, hidden/read-only fields and
/// uploads (which this surface cannot collect) never become public inputs. The
/// cap ([`MAX_FORM_FIELDS`]) and the order are part of the behaviour: a form
/// must not grow a larger attack surface because a custom field was added.
fn derived_fields(meta: &ferris_schema::DoctypeMeta) -> Vec<WebFormField> {
    meta.fields
        .iter()
        .filter(|field| {
            !field.hidden
                && !field.read_only
                && !LAYOUT_FIELDTYPES.contains(&field.fieldtype.as_str())
                && !UNSUPPORTED_FIELDTYPES.contains(&field.fieldtype.as_str())
                && !is_system_field(&field.fieldname)
        })
        .take(MAX_FORM_FIELDS)
        .map(|field| WebFormField {
            fieldname: field.fieldname.clone(),
            label: field
                .label
                .clone()
                .filter(|label| !label.trim().is_empty())
                .unwrap_or_else(|| field.fieldname.clone()),
            fieldtype: field.fieldtype.clone(),
            reqd: field.reqd,
            options: options_of(field),
            idx: 0,
        })
        .collect()
}

/// The newline-separated `options` of a `Select` metadata field.
fn options_of(field: &ferris_schema::FieldMeta) -> Vec<String> {
    field
        .options
        .as_deref()
        .map(|options| {
            options
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// The declared `Web Form Field` rows, in `idx` order and de-duplicated.
fn declared_fields_from_value(value: &Value) -> Vec<WebFormField> {
    let mut rows: Vec<WebFormField> = value
        .get("web_form_fields")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(declared_field_from_row).collect())
        .unwrap_or_default();
    rows.sort_by_key(|field| field.idx);
    let mut seen = std::collections::HashSet::new();
    rows.retain(|field| seen.insert(field.fieldname.clone()));
    rows
}

fn declared_field_from_row(row: &Value) -> Option<WebFormField> {
    let fieldname = row.get("fieldname").and_then(Value::as_str)?.trim();
    if fieldname.is_empty() {
        return None;
    }
    let fieldtype = row
        .get("fieldtype")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|fieldtype| !fieldtype.is_empty())
        .unwrap_or("Data");
    let options = row
        .get("options")
        .and_then(Value::as_str)
        .map(|options| {
            options
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    Some(WebFormField {
        fieldname: fieldname.to_string(),
        label: row
            .get("label")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .unwrap_or(fieldname)
            .to_string(),
        fieldtype: fieldtype.to_string(),
        reqd: stored_flag(row.get("reqd")),
        options,
        idx: row
            .get("idx")
            .and_then(Value::as_i64)
            .or_else(|| {
                row.get("idx")
                    .and_then(Value::as_str)
                    .and_then(|idx| idx.trim().parse().ok())
            })
            .unwrap_or(0),
    })
}

/// A missing field becomes `Null`; present text stays a string, which is what
/// lets `validate` report a bad number as "must be a number".
fn string_or_null(raw: Option<&str>) -> Value {
    raw.map_or(Value::Null, |raw| Value::String(raw.to_string()))
}

/// The values a browser sends for a checked box.
fn truthy_field(raw: &str) -> bool {
    matches!(raw.trim(), "1" | "on" | "true" | "yes")
}

/// Fieldnames the engine owns; a public form never collects them.
fn is_system_field(fieldname: &str) -> bool {
    fieldname == "name"
        || fieldname == "docstatus"
        || ferris_document::SYSTEM_FIELDS.contains(&fieldname)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn form(require_login: bool) -> WebForm {
        let mut form = WebForm::new(
            "Contact",
            "Lead",
            vec![
                WebFormField::new("email", "Email", "Email").required(),
                WebFormField::new("message", "Message", "Data").required(),
                WebFormField::new("age", "Age", "Int"),
                WebFormField::new("accept", "Accept terms", "Check").required(),
            ],
        );
        form.require_login = require_login;
        form.allow_guest = true;
        form
    }

    #[test]
    fn textfields_and_labels_render_escaped() {
        let html = form(false).render_html("/contact", Some("token-1"), None);
        assert!(html.contains("<label for=\"email\">Email</label>"));
        assert!(html.contains("type=\"email\""));
        assert!(html.contains("name=\"_csrf\" value=\"token-1\""));
        assert!(html.contains("name=\"_website\""));
        assert!(html.contains("required"));
    }

    #[test]
    fn a_honeypot_and_csrf_field_are_not_submission_fields() {
        let form = form(false);
        let mut fields = HashMap::from([
            ("email".to_string(), "a@example.com".to_string()),
            ("message".to_string(), "hi".to_string()),
            ("_website".to_string(), "bot".to_string()),
        ]);
        fields.insert("accept".to_string(), "on".to_string());
        let submission = form.submission_from_fields(&fields);
        assert_eq!(
            submission.get("email").and_then(Value::as_str),
            Some("a@example.com")
        );
        assert!(submission.get("_website").is_none());
        assert!(form.validate(&submission).is_ok());
    }

    #[test]
    fn an_unchecked_required_checkbox_fails_validation() {
        let form = form(false);
        let fields = HashMap::from([
            ("email".to_string(), "a@example.com".to_string()),
            ("message".to_string(), "hi".to_string()),
        ]);
        let submission = form.submission_from_fields(&fields);
        assert!(form.validate(&submission).is_err());
    }

    #[test]
    fn a_login_only_form_refuses_a_guest() {
        assert!(!form(true).can_submit(None));
        let user = User {
            id: "ada@example.com".to_string(),
            email: "ada@example.com".to_string(),
            ..Default::default()
        };
        assert!(form(true).can_submit(Some(&user)));
        assert!(form(false).can_submit(None));

        let mut closed = form(false);
        closed.allow_guest = false;
        assert!(!closed.can_submit(None));
        let row = ferris_core::value!({
            "route": "/closed",
            "doc_type": "User",
            "published": true,
            "allow_guest": false,
        });
        let stored = WebForm::from_value(&row).expect("published form resolves");
        assert!(
            !stored.can_submit(None),
            "an unflagged non-public DocType denies guests"
        );
    }

    /// A row saved before `allow_guest` existed keeps serving the public
    /// capture DocTypes, and nothing else: that is the whole compatibility
    /// bridge after the anonymous bypass was closed.
    #[test]
    fn a_legacy_row_only_keeps_the_public_doctype_allowlist() {
        let lead = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Lead",
            "published": true,
        });
        assert!(
            WebForm::from_value(&lead)
                .expect("published form")
                .can_submit(None)
        );
        let user = ferris_core::value!({
            "route": "/signup",
            "doc_type": "User",
            "published": true,
        });
        assert!(
            !WebForm::from_value(&user)
                .expect("published form")
                .can_submit(None)
        );
    }

    /// `success_url` is a redirect target, so only a local path survives.
    #[test]
    fn success_url_never_leaves_the_origin() {
        assert_eq!(
            safe_success_url("/thanks?ok=1").as_deref(),
            Some("/thanks?ok=1")
        );
        for bad in [
            "https://evil.test/",
            "//evil.test/",
            "/\\evil.test",
            "javascript:alert(1)",
            "thanks",
            "",
            "/thanks\nSet-Cookie: x=1",
        ] {
            assert!(safe_success_url(bad).is_none(), "accepted {bad:?}");
        }
        let mut form = form(false);
        form.success_url = "//evil.test".to_string();
        assert!(form.success_redirect().is_none());
        form.success_url = "/gracias".to_string();
        assert_eq!(form.success_redirect().as_deref(), Some("/gracias"));
    }

    #[test]
    fn declared_rows_select_order_and_label_against_the_target_meta() {
        let meta = ferris_schema::DoctypeMeta::new("Contact", "Website")
            .field(
                ferris_schema::FieldMeta::data("email")
                    .label("E-mail")
                    .required(),
            )
            .field(ferris_schema::FieldMeta::small_text("message").label("Message"))
            .field(ferris_schema::FieldMeta::data("subject").label("Subject"))
            .field(ferris_schema::FieldMeta::attach("resume").label("Résumé"));
        let row = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Contact",
            "published": true,
            "success_url": "/gracias",
            "allow_multiple": false,
            "allow_edit": true,
            "show_list": true,
            "web_form_fields": [
                { "fieldname": "subject", "label": "Asunto", "fieldtype": "Data", "reqd": true, "idx": 2 },
                { "fieldname": "email", "label": "Correo", "fieldtype": "Email", "reqd": false, "idx": 1 },
                { "fieldname": "resume", "label": "CV", "fieldtype": "Attach", "reqd": false, "idx": 3 },
            ],
        });
        let form = WebForm::from_value(&row)
            .expect("published form resolves")
            .resolve_fields(Some(&meta))
            .expect("declared fields resolve");
        assert!(!form.allow_multiple);
        assert!(form.allow_edit);
        assert!(form.show_list);
        let names: Vec<_> = form.fields.iter().map(|f| f.fieldname.as_str()).collect();
        assert_eq!(names, vec!["email", "subject", "resume"]);
        assert_eq!(form.fields[0].label, "Correo");
        assert_eq!(form.fields[1].label, "Asunto");
        assert!(form.fields[1].reqd, "the row marks it mandatory");
        assert!(
            form.fields[0].reqd,
            "a metadata-mandatory field stays mandatory"
        );
        assert!(!form.fields[2].is_supported(), "Attach is never an input");
        let html = form.render_html("/contact", None, None);
        assert!(
            !html.contains("name=\"resume\""),
            "no text box for an upload"
        );
        assert!(html.contains("uploads are not available"));
        assert!(
            form.validate(&ferris_core::value!({
                "email": "a@example.com",
                "subject": "Hi",
                "resume": "/files/a.pdf",
            }))
            .is_err(),
            "a value sent for an upload is refused"
        );
    }

    #[test]
    fn a_declared_field_missing_from_the_target_is_refused() {
        let meta = ferris_schema::DoctypeMeta::new("Contact", "Website")
            .field(ferris_schema::FieldMeta::data("email").label("Email"));
        let row = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Contact",
            "published": true,
            "web_form_fields": [{ "fieldname": "gone", "fieldtype": "Data", "idx": 1 }],
        });
        let form = WebForm::from_value(&row).expect("published form resolves");
        assert!(form.resolve_fields(Some(&meta)).is_err());
    }

    /// Without declared rows the form keeps deriving the target's editable
    /// fields, exactly as before the child table existed.
    #[test]
    fn a_form_without_rows_still_derives_the_target_meta() {
        let meta = ferris_schema::DoctypeMeta::new("Contact", "Website")
            .field(ferris_schema::FieldMeta::data("title").label("Title"))
            .field(ferris_schema::FieldMeta::attach("file").label("File"))
            .field(ferris_schema::FieldMeta::section_break("s").label("S"));
        let row = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Contact",
            "published": true,
        });
        let form = WebForm::from_value(&row)
            .expect("published form resolves")
            .resolve_fields(Some(&meta))
            .expect("derived fields resolve");
        let names: Vec<_> = form.fields.iter().map(|f| f.fieldname.as_str()).collect();
        assert_eq!(names, vec!["title"], "layout and upload fields are skipped");
    }

    #[test]
    fn a_draft_or_routeless_form_is_not_public() {
        let row = ferris_core::value!({
            "route": "/contact",
            "doc_type": "Lead",
            "published": false,
        });
        assert!(WebForm::from_value(&row).is_none());
        let published = ferris_core::value!({
            "route": "/Contact/",
            "doc_type": "Lead",
            "published": true,
            "login_required": false,
        });
        let form = WebForm::from_value(&published).expect("published form resolves");
        assert_eq!(form.route, "/contact");
        assert!(!form.require_login);
    }
}
