//! The Virtual `DocField` bridge: dispatch to the reserved `virtual-field`
//! route.
//!
//! A `DocField` an app declares with `"virtual": true` is computed on read. The
//! engine resolves the provider registered for `(doctype, field)` and calls it
//! with the **already redacted** document (see
//! `ferris_document::VirtualFieldContextProvider`); [`Plugin::virtual_field`] is
//! the host half of that provider. Like the Virtual `DocType` bridge it rides on
//! `handle-request` under a reserved route id instead of a new world export, so
//! the WIT contract stays additive and every existing component still
//! instantiates.
//!
//! The synthetic request is `POST /virtual-field` with:
//!
//! ```json
//! {"doctype": "Invoice", "field": "total", "doc": { … }}
//! ```
//!
//! `doc` is the caller-authorized, redacted projection: a `Password` hash or a
//! field above the caller's permlevel is already absent, so the guest cannot
//! read what the engine refused. A `200` answer is the field's JSON value; every
//! other status becomes a typed [`WasmError`], which the adapter in
//! `store::virtual_provider` maps onto the core taxonomy (`404` →
//! `VirtualFieldProviderMissing`, `403` → `PermissionDenied`, …).
//!
//! Re-entry, traps and expired deadlines have the same guarantees as
//! `virtual-call`: the instance is never locked twice and one broken app cannot
//! take the server down.

use ferris_auth::User;
use serde_json::json;

use super::instance::Plugin;
use crate::error::{PluginErrorKind, Result as FResult, WasmError};
use crate::{Request, Response};

/// The reserved `route-id` the host uses to compute a Virtual `DocField`.
///
/// No inbound request can carry it: the router only dispatches declared route
/// ids, [`crate::PLUGIN_ROUTE_ID`] and `method:<name>`. A declared route with
/// this id is refused at load, exactly like `virtual-call`.
pub const VIRTUAL_FIELD_ROUTE_ID: &str = "virtual-field";

/// The reserved `route-id` the host uses to compute **several** Virtual
/// `DocField`s for a page in one call.
///
/// The single-field id stays for a detail read and for a provider that did not
/// declare the batch surface; a list with `n` rows and `f` fields makes one
/// round trip here instead of `n × f`.
pub const VIRTUAL_FIELDS_ROUTE_ID: &str = "virtual-fields";

impl Plugin {
    /// Ask the guest to compute one Virtual `DocField`.
    ///
    /// `document` is the redacted document as JSON. The answer is the guest's
    /// JSON value for the field, unparsed: the adapter that knows the declared
    /// field parses it against the core [`ferris_core::Value`].
    ///
    /// # Errors
    ///
    /// Returns [`WasmError::VirtualFieldReentry`] when the calling task is
    /// already inside this instance, [`WasmError::PluginError`] for the typed
    /// error the guest answered (or the status it chose), and
    /// [`WasmError::Trap`] when the guest trapped or the epoch deadline
    /// interrupted it.
    ///
    /// Synchronous for the same reason as
    /// [`Plugin::virtual_call`](crate::Plugin::virtual_call): the Core
    /// `VirtualFieldContextProvider` trait is synchronous, so this is a
    /// documented `setup::block_on` bridge, guarded before it crosses.
    pub fn virtual_field(
        &self,
        doctype: &str,
        field: &str,
        document: &str,
        user: Option<User>,
    ) -> FResult<String> {
        // Checked before the request path, which would wait on the instance
        // lock the current task already holds.
        if crate::plugin::in_guest_call() {
            return Err(WasmError::VirtualFieldReentry {
                doctype: doctype.to_string(),
                field: field.to_string(),
            });
        }
        let document: serde_json::Value =
            serde_json::from_str(document).map_err(|error| WasmError::VirtualFieldPayload {
                doctype: doctype.to_string(),
                field: field.to_string(),
                message: error.to_string(),
            })?;
        let envelope = serde_json::to_vec(&json!({
            "doctype": doctype,
            "field": field,
            "doc": document,
        }))
        .map_err(|error| WasmError::VirtualFieldPayload {
            doctype: doctype.to_string(),
            field: field.to_string(),
            message: error.to_string(),
        })?;
        let request = Request {
            method: "POST".to_string(),
            path: "/virtual-field".to_string(),
            query: String::new(),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: envelope,
            client_identity: None,
        };
        let response = crate::setup::block_on(self.handle_request_with_wait_owned(
            VIRTUAL_FIELD_ROUTE_ID,
            request,
            user,
            Some(super::call::VIRTUAL_LOCK_BUDGET),
            crate::budget::CallKind::Http,
        ))?;
        answer(&self.name, doctype, field, response)
    }

    /// Ask the guest to compute several Virtual `DocField`s for a page.
    ///
    /// `documents` are the redacted documents as JSON strings, in page order.
    /// The guest answers a JSON array with the same length: entry *i* is an
    /// object carrying every requested field for `documents[i]`. The adapter in
    /// `store::virtual_provider` validates the shape before setting any value.
    ///
    /// # Errors
    ///
    /// Same contract as [`Self::virtual_field`]: re-entry, a typed guest error,
    /// a trap or an expired deadline. A `404` is the guest saying it does not
    /// implement the batch id; the batch provider falls back to the single-field
    /// route, so an older component keeps working with `n × f` round trips.
    pub fn virtual_fields(
        &self,
        doctype: &str,
        fields: &[&str],
        documents: &[String],
        user: Option<User>,
    ) -> FResult<String> {
        if crate::plugin::in_guest_call() {
            return Err(WasmError::VirtualFieldsReentry {
                doctype: doctype.to_string(),
            });
        }
        let docs: Vec<serde_json::Value> = documents
            .iter()
            .map(|document| serde_json::from_str(document))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|error| WasmError::VirtualFieldsPayload {
                doctype: doctype.to_string(),
                message: error.to_string(),
            })?;
        let envelope = serde_json::to_vec(&json!({
            "doctype": doctype,
            "fields": fields,
            "docs": docs,
        }))
        .map_err(|error| WasmError::VirtualFieldsPayload {
            doctype: doctype.to_string(),
            message: error.to_string(),
        })?;
        let request = Request {
            method: "POST".to_string(),
            path: "/virtual-fields".to_string(),
            query: String::new(),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: envelope,
            client_identity: None,
        };
        let response = crate::setup::block_on(self.handle_request_with_wait_owned(
            VIRTUAL_FIELDS_ROUTE_ID,
            request,
            user,
            Some(super::call::VIRTUAL_LOCK_BUDGET),
            crate::budget::CallKind::Http,
        ))?;
        answer_batch(&self.name, doctype, response)
    }
}

/// Read the answer body, or turn the guest's status into its typed error.
fn answer(plugin: &str, doctype: &str, field: &str, response: Response) -> FResult<String> {
    let status = response.status;
    if (200..300).contains(&status) {
        return String::from_utf8(response.body).map_err(|error| WasmError::VirtualFieldPayload {
            doctype: doctype.to_string(),
            field: field.to_string(),
            message: format!("the answer is not UTF-8: {error}"),
        });
    }
    let message = String::from_utf8_lossy(&response.body).into_owned();
    let message = if message.trim().is_empty() {
        format!("the app answered HTTP {status} for a virtual-field")
    } else {
        message
    };
    let kind = match status {
        401 | 403 => PluginErrorKind::PermissionDenied,
        404 => PluginErrorKind::NotFound,
        409 => PluginErrorKind::Conflict,
        400 | 422 => PluginErrorKind::ValidationFailed,
        429 => PluginErrorKind::RateLimited(1),
        504 => PluginErrorKind::Timeout,
        _ => PluginErrorKind::Internal,
    };
    Err(WasmError::PluginError {
        name: plugin.to_string(),
        call: "virtual-field",
        kind,
        message,
    })
}

/// Read the batch answer body, or turn the guest's status into its typed error.
fn answer_batch(plugin: &str, doctype: &str, response: Response) -> FResult<String> {
    let status = response.status;
    if (200..300).contains(&status) {
        return String::from_utf8(response.body).map_err(|error| WasmError::VirtualFieldsPayload {
            doctype: doctype.to_string(),
            message: format!("the answer is not UTF-8: {error}"),
        });
    }
    let message = String::from_utf8_lossy(&response.body).into_owned();
    let message = if message.trim().is_empty() {
        format!("the app answered HTTP {status} for a virtual-fields batch")
    } else {
        message
    };
    let kind = match status {
        401 | 403 => PluginErrorKind::PermissionDenied,
        404 => PluginErrorKind::NotFound,
        409 => PluginErrorKind::Conflict,
        400 | 422 => PluginErrorKind::ValidationFailed,
        429 => PluginErrorKind::RateLimited(1),
        504 => PluginErrorKind::Timeout,
        _ => PluginErrorKind::Internal,
    };
    Err(WasmError::PluginError {
        name: plugin.to_string(),
        call: "virtual-fields",
        kind,
        message,
    })
}
