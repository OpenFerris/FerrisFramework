//! `Letterhead` rows: listing, resolution and the data the renderer paints.
//!
//! A letterhead is install-wide presentation data, exactly like a `Print
//! Format`, so the row is read with a system context: requiring `Read` on
//! `Letterhead` would hide the header from the people who print. Which
//! letterhead applies is decided in three steps:
//!
//! 1. the `Print Format` row's own `letterhead` link (a broken link is an
//!    error, because the administrator asked for it explicitly);
//! 2. the `Print Settings` Single's `letterhead`;
//! 3. the enabled `Letterhead` row flagged `default`.
//!
//! A missing or disabled row in step 2 falls through to step 3, so deleting a
//! letterhead never stops every document in the install from printing.

use ferris_core::{DocumentError, Error, Result, ValidationError, Value};
use ferris_document::{DocumentEngine, EngineContext, ListQuery};
use serde_json::json;

use crate::{Letterhead, PrintFormatDef};

use super::host::PrintHost;

/// The `DocType` that owns the header, footer and logo.
pub const LETTERHEAD: &str = "Letterhead";

/// The letterhead named by a row, resolved strictly.
///
/// # Errors
///
/// `NotFound` when the name does not exist, and a validation error when the row
/// is disabled or paints nothing.
async fn letterhead_by_name(host: &PrintHost, name: &str) -> Result<Letterhead> {
    let doc = fetch(host, name).await?.ok_or_else(|| {
        Error::Document(DocumentError::NotFound {
            doctype: LETTERHEAD.to_string(),
            name: name.to_string(),
        })
    })?;
    to_letterhead(&doc)
}

/// Resolve the letterhead of a render.
///
/// `requested` is the format's (or the request's) link and wins; `settings` is
/// the install-wide fallback. Both are trimmed, and an empty value is `None`.
///
/// # Errors
///
/// A storage error while reading the rows, or the error of an explicitly
/// requested letterhead (unknown, disabled or empty).
pub async fn resolve_letterhead(
    host: &PrintHost,
    requested: Option<&str>,
    settings: Option<&str>,
) -> Result<Option<Letterhead>> {
    if let Some(name) = non_empty(requested) {
        return letterhead_by_name(host, name).await.map(Some);
    }
    if let Some(name) = non_empty(settings)
        && let Some(doc) = fetch(host, name).await?
        && let Ok(letterhead) = to_letterhead(&doc)
    {
        return Ok(Some(letterhead));
    }
    for doc in letterhead_docs(host).await? {
        if is_default(&doc)
            && let Ok(letterhead) = to_letterhead(&doc)
        {
            return Ok(Some(letterhead));
        }
    }
    Ok(None)
}

/// Replace the format's letterhead when the request names one.
///
/// A request-level `letterhead` is an explicit choice, so an unknown or
/// disabled row is an error instead of a silent fallback.
///
/// # Errors
///
/// The error of the explicitly requested letterhead.
pub async fn apply_override(
    host: &PrintHost,
    format: &mut PrintFormatDef,
    requested: Option<&str>,
) -> Result<()> {
    if let Some(name) = non_empty(requested) {
        format.letterhead = Some(letterhead_by_name(host, name).await?);
    }
    Ok(())
}

/// The letterheads the Desk offers in its selectors: enabled and paintable.
///
/// # Errors
///
/// A storage error while listing the rows.
pub async fn available_letterheads(host: &PrintHost) -> Result<Vec<Value>> {
    let docs = letterhead_docs(host).await?;
    Ok(docs
        .iter()
        // The selector offers what the renderer accepts: a disabled, empty or
        // otherwise unusable row would fail the print it was chosen for.
        .filter_map(|doc| {
            let letterhead = to_letterhead(doc).ok()?;
            let title = doc_str(doc, "letterhead_name");
            let title = if title.is_empty() {
                letterhead.name.clone()
            } else {
                title
            };
            Some(
                json!({
                    "name": letterhead.name,
                    "letterhead_name": title,
                    "logo": letterhead.logo.unwrap_or_default(),
                    "default": is_default(doc),
                })
                .into(),
            )
        })
        .collect())
}

/// Every `Letterhead` row, newest first, read with a system context.
async fn letterhead_docs(host: &PrintHost) -> Result<Vec<Value>> {
    let meta = ferris_api::store::effective_meta(&host.api.pool, LETTERHEAD).await?;
    let mut ctx = EngineContext::new(LETTERHEAD.to_string(), "");
    ctx.meta = meta.as_ref();
    ctx.user = None;
    ctx.allow_anonymous = true;
    let query = ListQuery {
        limit: Some(100),
        order_by: Some("modified desc".to_string()),
        ..Default::default()
    };
    let (docs, _) = DocumentEngine::new(host.api.pool.clone())
        .list(&ctx, &query)
        .await?;
    Ok(docs)
}

async fn fetch(host: &PrintHost, name: &str) -> Result<Option<Value>> {
    let meta = ferris_api::store::effective_meta(&host.api.pool, LETTERHEAD).await?;
    let mut ctx = EngineContext::new(LETTERHEAD.to_string(), "");
    ctx.meta = meta.as_ref();
    ctx.user = None;
    ctx.allow_anonymous = true;
    match DocumentEngine::new(host.api.pool.clone())
        .get(&ctx, name)
        .await
    {
        Ok(doc) => Ok(Some(doc)),
        Err(Error::Document(DocumentError::NotFound { .. })) => Ok(None),
        Err(error) => Err(error),
    }
}

/// Map a stored row onto the renderer's data.
///
/// The logo is dropped, with a warning, when it is not a safe relative path:
/// failing the whole document for a stray `..` would be worse than printing
/// without the logo.
fn to_letterhead(doc: &Value) -> Result<Letterhead> {
    let name = doc_str(doc, "name");
    if !is_enabled(doc) {
        return Err(invalid(format!("letterhead `{name}` is disabled")));
    }
    let mut letterhead = Letterhead {
        name,
        header: doc_str(doc, "header"),
        footer: doc_str(doc, "footer"),
        logo: doc
            .get("logo")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|logo| !logo.is_empty())
            .map(str::to_string),
    };
    if letterhead.logo.is_some() && letterhead.safe_logo().is_none() {
        tracing::warn!(
            letterhead = %letterhead.name,
            "print: ignoring a letterhead logo outside the template root"
        );
        letterhead.logo = None;
    }
    if letterhead.is_blank() {
        return Err(invalid(format!(
            "letterhead `{}` has no header, footer or logo",
            letterhead.name
        )));
    }
    Ok(letterhead)
}

fn is_enabled(doc: &Value) -> bool {
    doc_bool(doc, "enabled", true) && !doc_bool(doc, "disabled", false)
}

fn is_default(doc: &Value) -> bool {
    doc_bool(doc, "default", false)
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn doc_str(doc: &Value, key: &str) -> String {
    doc.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn doc_bool(doc: &Value, key: &str, default: bool) -> bool {
    doc.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn invalid(message: impl Into<String>) -> Error {
    Error::Validation(ValidationError::Invalid(message.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_logo_outside_the_template_root_is_ignored() {
        for logo in ["../secret.png", "/etc/passwd", "http://example/x.png"] {
            let doc = json!({
                "name": "Head",
                "header": "ACME",
                "logo": logo,
            })
            .into();
            let letterhead = to_letterhead(&doc).expect("the header still applies");
            assert_eq!(letterhead.logo, None, "{logo}");
            assert_eq!(letterhead.header, "ACME");
        }
        let doc = json!({
            "name": "Head",
            "logo": "letterheads/logo.png",
        })
        .into();
        assert_eq!(
            to_letterhead(&doc).unwrap().logo.as_deref(),
            Some("letterheads/logo.png")
        );
    }

    #[test]
    fn a_disabled_or_empty_letterhead_is_a_clear_error() {
        let disabled: Value = json!({
            "name": "Old",
            "header": "ACME",
            "enabled": false,
        })
        .into();
        assert!(
            to_letterhead(&disabled)
                .unwrap_err()
                .to_string()
                .contains("disabled")
        );
        let empty: Value = json!({ "name": "Blank", "header": "  " }).into();
        assert!(
            to_letterhead(&empty)
                .unwrap_err()
                .to_string()
                .contains("no header")
        );
    }
}
