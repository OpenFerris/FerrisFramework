//! The WASM adapter for Virtual `DocType`s (audit A9/A10).
//!
//! [`ferris_document::VirtualDoctypeProvider`] is synchronous by design (see
//! `engine/support/virtual_fields.rs`), so the bridge owns the lock on the
//! plugin instance and dispatches the guest's reserved `virtual-call` route
//! (see [`crate::plugin::VIRTUAL_ROUTE_ID`]). It lives here, not in
//! `ferris-document`, because the engine must not depend on wasmtime: the engine
//! only knows the trait, and this module is one implementation of it.
//!
//! # What the host guarantees
//!
//! * **The engine authorizes first.** `DocumentEngine` evaluates the
//!   DocType-level rule (and row-level `User Permission`s on the rows it sees)
//!   *before* the provider runs; this adapter never widens that decision.
//! * **The caller travels with the call.** The ambient user bound on the
//!   instance is the caller of the operation, so the guest's own `data`/
//!   `platform` imports cannot read as a stale identity. Anonymous stays
//!   anonymous (the imports default-deny).
//! * **A broken guest is a typed error.** A guest rejection keeps its kind
//!   (`not-found` → 404, `permission-denied` → 403, …), a trap is
//!   `VirtualDoctypeProviderFailed`, and an expired epoch deadline is
//!   `VirtualDoctypeProviderTimeout` (504). Nothing panics, and the server keeps
//!   serving the other apps.
//!
//! # What the provider owns
//!
//! Filtering, ordering and pagination: `list` returns the requested page and
//! `count` returns the total ignoring `limit`/`offset`. The engine reports
//! `count` as the list total, so a provider whose `list` paginates and whose
//! `count` does not would restore the bug this adapter fixes.
//!
//! # Virtual `DocField`
//!
//! [`WasmVirtualFieldProvider`] is the `(doctype, field)`-bound adapter over the
//! reserved `virtual-field` route. The Core trait
//! [`ferris_document::VirtualFieldContextProvider`] receives the reading
//! `EngineContext` and the field name, so one process-wide registry can hold one
//! provider per declaration. The engine redacts the document **before** it
//! reaches the adapter, and `WasmVirtualFieldProvider` only forwards that
//! projection; a field the caller may not read is never serialized to the guest.
//! The `Weak` reference points at the app's **pool**, so a reload replaces the
//! binding instead of retaining a dead component, while a trap recovery inside
//! the pool keeps the same binding valid.

// The trait's error is `ferris_core::Error`, which is large by design; boxing it
// here would not change the trait every other provider implements.
#![allow(clippy::result_large_err)]

use std::sync::{Arc, Weak};

use ferris_core::{AuthzError, DocumentError, Error, Result, ValidationError, Value};
use ferris_document::engine::EngineContext;
use ferris_document::{ListFilter, ListQuery, VirtualDoctypeProvider, VirtualFieldContextProvider};
use serde_json::{Value as JsonValue, json};

use crate::{PluginErrorKind, PluginPool, WasmError};

/// A [`VirtualDoctypeProvider`] backed by one app's reserved `virtual-call` route.
pub(super) struct WasmVirtualProvider {
    /// The app pool that declared the `DocType`. Weak on purpose: the provider
    /// registry is process-wide and outlives a reload, so holding the pool
    /// strongly would keep a replaced component (and its memory) alive. The
    /// pool dispatches each call to one of its live instances.
    plugin: Weak<PluginPool>,
    doctype: String,
}

impl WasmVirtualProvider {
    /// Bind a virtual `DocType` to the instance that declared it. Called at
    /// wiring time, per declaration, and replaced on every reload.
    pub(super) fn new(plugin: &Arc<PluginPool>, doctype: &str) -> Self {
        Self {
            plugin: Arc::downgrade(plugin),
            doctype: doctype.to_string(),
        }
    }

    fn call(
        &self,
        ctx: &EngineContext<'_>,
        op: &str,
        name: Option<&str>,
        payload: &str,
    ) -> Result<String> {
        let plugin = self.plugin.upgrade().ok_or_else(|| {
            Error::Document(DocumentError::VirtualDoctypeProviderMissing {
                doctype: self.doctype.clone(),
            })
        })?;
        plugin
            .virtual_call(op, &self.doctype, name, payload, ctx.user.clone())
            .map_err(|error| bridge_error(&self.doctype, name, op, error))
    }

    fn call_json(
        &self,
        ctx: &EngineContext<'_>,
        op: &str,
        name: Option<&str>,
        payload: &str,
    ) -> Result<Value> {
        let answer = self.call(ctx, op, name, payload)?;
        serde_json::from_str(&answer).map_err(|error| {
            Error::Document(DocumentError::VirtualDoctypeProviderFailed {
                doctype: self.doctype.clone(),
                message: format!("`{op}` answered invalid JSON: {error}"),
            })
        })
    }
}

impl VirtualDoctypeProvider for WasmVirtualProvider {
    fn list(&self, ctx: &EngineContext<'_>, query: &ListQuery) -> Result<Vec<Value>> {
        let payload = query_json(query)?;
        let answer = self.call(ctx, "list", None, &payload)?;
        serde_json::from_str(&answer).map_err(|error| {
            Error::Document(DocumentError::VirtualDoctypeProviderFailed {
                doctype: self.doctype.clone(),
                message: format!("`list` answered invalid JSON: {error}"),
            })
        })
    }

    fn count(&self, ctx: &EngineContext<'_>, query: &ListQuery) -> Result<u64> {
        // Deliberately not the trait default: `list` honours `limit`/`offset`,
        // so counting the page would report the page size as the total.
        let payload = query_json(query)?;
        let answer = self.call(ctx, "count", None, &payload)?;
        serde_json::from_str::<u64>(answer.trim()).map_err(|error| {
            Error::Document(DocumentError::VirtualDoctypeProviderFailed {
                doctype: self.doctype.clone(),
                message: format!("`count` answered `{answer}`, not a JSON number: {error}"),
            })
        })
    }

    fn get(&self, ctx: &EngineContext<'_>, name: &str) -> Result<Value> {
        self.call_json(ctx, "get", Some(name), "")
    }

    fn create(&self, ctx: &EngineContext<'_>, data: Value) -> Result<Value> {
        let payload = document_json(&data)?;
        self.call_json(ctx, "create", None, &payload)
    }

    fn update(&self, ctx: &EngineContext<'_>, name: &str, data: Value) -> Result<Value> {
        let payload = document_json(&data)?;
        self.call_json(ctx, "update", Some(name), &payload)
    }

    fn delete(&self, ctx: &EngineContext<'_>, name: &str) -> Result<()> {
        self.call(ctx, "delete", Some(name), "")?;
        Ok(())
    }
}

/// A [`VirtualFieldContextProvider`] backed by one app's reserved
/// `virtual-field` route.
///
/// One provider per `(doctype, field)` declaration. The pool reference is
/// `Weak` for the same reason as [`WasmVirtualProvider`]: the registry is
/// process-wide and outlives a reload, so a strong reference would keep the
/// replaced component and its memory alive.
pub(super) struct WasmVirtualFieldProvider {
    plugin: Weak<PluginPool>,
    doctype: String,
    field: String,
}

impl WasmVirtualFieldProvider {
    /// Bind `doctype.field` to the instance that declared it. Called at wiring
    /// time and replaced on every reload.
    pub(super) fn new(plugin: &Arc<PluginPool>, doctype: &str, field: &str) -> Self {
        Self {
            plugin: Arc::downgrade(plugin),
            doctype: doctype.to_string(),
            field: field.to_string(),
        }
    }
}

impl VirtualFieldContextProvider for WasmVirtualFieldProvider {
    fn compute(&self, ctx: &EngineContext<'_>, field: &str, document: &Value) -> Result<Value> {
        let plugin = self.plugin.upgrade().ok_or_else(|| {
            Error::Document(DocumentError::VirtualFieldProviderMissing {
                doctype: self.doctype.clone(),
                field: self.field.clone(),
            })
        })?;
        let document = serde_json::to_string(document).map_err(|error| {
            Error::Document(DocumentError::VirtualFieldProviderFailed {
                doctype: self.doctype.clone(),
                field: self.field.clone(),
                message: format!("the redacted document could not be encoded: {error}"),
            })
        })?;
        let answer = plugin
            .virtual_field(&self.doctype, field, &document, ctx.user.clone())
            .map_err(|error| bridge_field_error(&self.doctype, field, error))?;
        serde_json::from_str(&answer).map_err(|error| {
            Error::Document(DocumentError::VirtualFieldProviderFailed {
                doctype: self.doctype.clone(),
                field: field.to_string(),
                message: format!("`virtual-field` answered invalid JSON: {error}"),
            })
        })
    }
}

/// The list query as the `virtual-call` contract documents it.
///
/// The shape mirrors [`ListQuery`]; `filter_ops` rows are `[field, op, value,
/// or]` with the engine's own operator tokens, so the guest sees the same
/// predicates the SQL path would.
fn query_json(query: &ListQuery) -> Result<String> {
    let filter_ops: Vec<JsonValue> = query
        .filter_ops
        .iter()
        .map(filter_json)
        .collect::<Result<_>>()?;
    let only_names: Option<Vec<&String>> = query
        .only_names
        .as_ref()
        .map(|names| names.iter().collect());
    let value = json!({
        "filters": query.filters,
        "filter_ops": filter_ops,
        "only_names": only_names,
        "search": query.search,
        "order_by": query.order_by,
        "fields": query.fields,
        "limit": query.limit,
        "offset": query.offset,
    });
    Ok(serde_json::to_string(&value)?)
}

fn filter_json(filter: &ListFilter) -> Result<JsonValue> {
    let value = serde_json::to_value(&filter.value)?;
    Ok(json!([filter.field, filter.op.as_str(), value, filter.or]))
}

fn document_json(value: &Value) -> Result<String> {
    Ok(serde_json::to_string(value)?)
}

/// Map the bridge failure onto the core taxonomy, preserving the guest's kind.
///
/// The engine's list/get/write callers already authorized the operation; a
/// `permission-denied` here is the provider's own finer-grained rule (a
/// row-level ownership check its backend can express and the `DocType` metadata
/// cannot), which the host must not swallow.
fn bridge_error(doctype: &str, name: Option<&str>, op: &str, error: WasmError) -> Error {
    // An instance that stays busy past the wait budget (a cycle between two
    // apps) and a guest that outlived the epoch deadline are both retryable
    // timeouts.
    if error.is_timeout() || matches!(error, WasmError::PluginBusy { .. }) {
        return Error::Document(DocumentError::VirtualDoctypeProviderTimeout {
            doctype: doctype.to_string(),
        });
    }
    let text = error.to_string();
    let WasmError::PluginError { kind, message, .. } = error else {
        return failed(doctype, text);
    };
    match kind {
        PluginErrorKind::NotFound => name.map_or_else(
            || failed(doctype, message),
            |name| {
                Error::Document(DocumentError::NotFound {
                    doctype: doctype.to_string(),
                    name: name.to_string(),
                })
            },
        ),
        PluginErrorKind::PermissionDenied => Error::Authz(AuthzError::PermissionDenied {
            action: op.to_string(),
            resource: format!("{doctype} {}", name.unwrap_or("*")),
        }),
        PluginErrorKind::ValidationFailed => Error::Validation(ValidationError::Invalid(message)),
        PluginErrorKind::Conflict => name.map_or_else(
            || Error::Validation(ValidationError::Constraint(message)),
            |name| {
                Error::Document(DocumentError::AlreadyExists {
                    doctype: doctype.to_string(),
                    name: name.to_string(),
                })
            },
        ),
        PluginErrorKind::Timeout => Error::Document(DocumentError::VirtualDoctypeProviderTimeout {
            doctype: doctype.to_string(),
        }),
        PluginErrorKind::RateLimited(_)
        | PluginErrorKind::Unsupported
        | PluginErrorKind::Unimplemented
        | PluginErrorKind::Internal => failed(doctype, message),
    }
}

fn failed(doctype: &str, message: String) -> Error {
    Error::Document(DocumentError::VirtualDoctypeProviderFailed {
        doctype: doctype.to_string(),
        message,
    })
}

/// Map a failed `virtual-field` call onto the core taxonomy.
///
/// The engine already authorized the field and redacted the document; a
/// `permission-denied` here is the app's own finer-grained rule and must not be
/// swallowed. A `404` means the app declared the field but serves no provider
/// for it, which is the same configuration defect as a missing registration, so
/// it maps to [`DocumentError::VirtualFieldProviderMissing`]. Every other
/// failure — a trap, an expired deadline, a malformed answer or a `500` — is
/// [`DocumentError::VirtualFieldProviderFailed`], never a persisted value.
fn bridge_field_error(doctype: &str, field: &str, error: WasmError) -> Error {
    if error.is_timeout() || matches!(error, WasmError::PluginBusy { .. }) {
        return field_failed(
            doctype,
            field,
            "the provider did not answer within the call deadline".to_string(),
        );
    }
    let text = error.to_string();
    let WasmError::PluginError { kind, message, .. } = error else {
        return field_failed(doctype, field, text);
    };
    match kind {
        PluginErrorKind::NotFound => Error::Document(DocumentError::VirtualFieldProviderMissing {
            doctype: doctype.to_string(),
            field: field.to_string(),
        }),
        PluginErrorKind::PermissionDenied => Error::Authz(AuthzError::PermissionDenied {
            action: "read".to_string(),
            resource: format!("{doctype}.{field}"),
        }),
        PluginErrorKind::ValidationFailed => Error::Validation(ValidationError::Invalid(message)),
        PluginErrorKind::Conflict
        | PluginErrorKind::RateLimited(_)
        | PluginErrorKind::Timeout
        | PluginErrorKind::Unsupported
        | PluginErrorKind::Unimplemented
        | PluginErrorKind::Internal => field_failed(doctype, field, message),
    }
}

fn field_failed(doctype: &str, field: &str, message: String) -> Error {
    Error::Document(DocumentError::VirtualFieldProviderFailed {
        doctype: doctype.to_string(),
        field: field.to_string(),
        message,
    })
}
