//! `data` import bridge: documents, naming series and schema
//! metadata, forwarded into [`HostApi`](crate::host::HostApi).
//!
//! Two things happen here that a plain host call would not need:
//!
//! - the **capability gate** ([`HostState::require`](crate::host::HostState::require)):
//!   a call the app was not granted fails with `permission-denied` before the
//!   service is touched — reads need `docstore-read`, writes `docstore-write`,
//!   series allocation `docstore-write`;
//! - the **shape adaptation**: `write`/`apply` take the typed `write-op` record
//!   (kind + optional name/data + disposition) and `get` is positional (`none`
//!   for a missing row), so the guest needs neither a single-document `get` nor
//!   a strict batch read.

use crate::ferris::framework::data as wit_data;
use crate::ferris::framework::types::Error as WitError;
use crate::host::{
    BridgeError, Capability, DocAggregateSpec, DocOp, DocRecord, HostApi, HostState, ListDocsQuery,
    WriteDisposition,
};
use ferris_document::AppCommandScope;

use super::data_refs::{
    apply_one, require_reference, require_target, require_transition, validate_body_refs,
};
use super::{bridge, classify, with_state};

impl crate::ferris::framework::data::Host for HostState {}

impl<T> crate::ferris::framework::data::HostWithStore<T> for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn list(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        query: wit_data::Query,
    ) -> Result<Vec<wit_data::Document>, WitError> {
        let query = ListDocsQuery::from_wit(query);
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(call.api().docstore_list(&doctype, &query).await)
            .map(|docs| docs.into_iter().map(DocRecord::into_wit).collect())
    }

    async fn list_json(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        request: String,
    ) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(call.api().docstore_list_json(&doctype, &request).await)
    }

    async fn get(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        names: Vec<String>,
    ) -> Result<Vec<Option<wit_data::Document>>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        let found = classify(call.api().docstore_get_many(&doctype, &names).await)?;
        // The host service answers with the rows that exist, in `names`
        // order; the wire contract is *positional*, so a missing name
        // becomes `none` instead of shifting every later entry.
        //
        // Index the rows by borrowed name and clone the row only when the
        // wire value needs an owner. The previous map owned a second copy of
        // every name and document even when each name was requested once.
        let by_name: std::collections::HashMap<&str, usize> = found
            .iter()
            .enumerate()
            .map(|(index, doc)| (doc.name.as_str(), index))
            .collect();
        // A repeated name answers the same row every time: the map is read,
        // never drained.
        Ok(names
            .into_iter()
            .map(|name| {
                by_name
                    .get(name.as_str())
                    .map(|&index| found[index].clone().into_wit())
            })
            .collect())
    }

    async fn write(
        accessor: &wasmtime::component::Accessor<T, Self>,
        write: wit_data::WriteOp,
    ) -> Result<Option<wit_data::Document>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreWrite)?;
            Ok(state.call())
        })?;
        let op = DocOp::from_wit(write);
        let api = call.api();
        match op.kind.as_str() {
            "create" => {
                let data = require_data(&op).map_err(bridge)?;
                require_reference(&op).map_err(bridge)?;
                validate_body_refs(&op).map_err(bridge)?;
                // A single `create` with a batch handle still goes through the
                // batch primitive so the handle is registered consistently.
                if op.reference.is_some() {
                    return apply_one(api, &op).await;
                }
                let stored = match op.disposition {
                    WriteDisposition::Silent => {
                        classify(api.docstore_create_no_events(&op.doctype, data).await)?
                    }
                    WriteDisposition::EmitEvents => {
                        classify(api.docstore_create(&op.doctype, data).await)?
                    }
                };
                Ok(Some(stored.into_wit()))
            }
            "upsert" => {
                let data = require_data(&op).map_err(bridge)?;
                require_reference(&op).map_err(bridge)?;
                validate_body_refs(&op).map_err(bridge)?;
                // An upsert checks `expected-version` only when it finds an
                // existing row; the batch primitive owns that decision.
                if op.reference.is_some() || op.expected_version.is_some() {
                    return apply_one(api, &op).await;
                }
                let stored = match op.disposition {
                    WriteDisposition::Silent => {
                        classify(api.docstore_write_no_events(&op.doctype, data).await)?
                    }
                    WriteDisposition::EmitEvents => {
                        classify(api.docstore_upsert(&op.doctype, data).await)?
                    }
                };
                Ok(Some(stored.into_wit()))
            }
            "update" => {
                require_target(&op).map_err(bridge)?;
                let data = require_data(&op).map_err(bridge)?;
                validate_body_refs(&op).map_err(bridge)?;
                // A version precondition is enforced by the batch primitive,
                // whose context carries `expected-version`; a plain update keeps
                // the single-call path.
                if op.reference.is_some() || op.expected_version.is_some() {
                    return apply_one(api, &op).await;
                }
                let stored = match op.disposition {
                    WriteDisposition::Silent => classify(
                        api.docstore_update_no_events(&op.doctype, &op.name, data)
                            .await,
                    )?,
                    WriteDisposition::EmitEvents => {
                        classify(api.docstore_update(&op.doctype, &op.name, data).await)?
                    }
                };
                Ok(Some(stored.into_wit()))
            }
            "delete" => {
                require_target(&op).map_err(bridge)?;
                if op.reference.is_some() || op.expected_version.is_some() {
                    return apply_one(api, &op).await;
                }
                match op.disposition {
                    WriteDisposition::Silent => {
                        classify(api.docstore_delete_no_events(&op.doctype, &op.name).await)?;
                    }
                    WriteDisposition::EmitEvents => {
                        classify(api.docstore_delete(&op.doctype, &op.name).await)?;
                    }
                }
                Ok(None)
            }
            "submit" | "cancel" => {
                require_transition(&op).map_err(bridge)?;
                // One transition through the same batch primitive the multi-op
                // call uses: the engine runs the lifecycle inside one
                // transaction and delivers its after-points after the commit.
                apply_one(api, &op).await
            }
            other => Err(bridge(BridgeError::Unsupported(format!(
                "data.write with unknown op `{other}`"
            )))),
        }
    }

    async fn apply(
        accessor: &wasmtime::component::Accessor<T, Self>,
        ops: Vec<wit_data::WriteOp>,
        idempotency_key: Option<String>,
    ) -> Result<Vec<Option<wit_data::Document>>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreWrite)?;
            Ok(state.call())
        })?;
        let ops: Vec<DocOp> = ops.into_iter().map(DocOp::from_wit).collect();
        let scope = match idempotency_key {
            Some(key) => Some(app_command_scope(&call, key, &ops)?),
            None => None,
        };
        // Validate every op's shape before the batch opens. The engine owns
        // reference resolution (a handle only sees earlier ops); the bridge
        // rejects a bad selector or a malformed `$ref` so the guest gets a
        // `validation-failed` with the op named.
        let mut has_body_refs = false;
        for op in &ops {
            match op.kind.as_str() {
                "create" | "upsert" => {
                    require_reference(op).map_err(bridge)?;
                    has_body_refs |= validate_body_refs(op).map_err(bridge)?;
                }
                "update" => {
                    require_target(op).map_err(bridge)?;
                    require_data(op).map_err(bridge)?;
                    has_body_refs |= validate_body_refs(op).map_err(bridge)?;
                }
                "delete" => require_target(op).map_err(bridge)?,
                "submit" | "cancel" => require_transition(op).map_err(bridge)?,
                _ => {}
            }
        }
        let one_doctype = ops
            .first()
            .is_none_or(|first| ops.iter().all(|op| op.doctype == first.doctype));
        let uniform_disposition = ops
            .first()
            .is_none_or(|first| ops.iter().all(|op| op.disposition == first.disposition));
        // A handle makes the batch stateful even when every op is a create
        // (duplicate handles are an error), so those batches go to the engine
        // too instead of the stateless `create_bulk` fast path.
        let no_references = ops.iter().all(|op| op.reference.is_none());
        if scope.is_none()
            && one_doctype
            && uniform_disposition
            && no_references
            && !has_body_refs
            && ops.iter().all(|op| op.kind == "create")
        {
            // A create-only batch over one DocType is `create_bulk`: one
            // transaction, one context, the cheapest path. Everything else
            // (create + submit/cancel, several DocTypes, mixed dispositions)
            // goes through the engine's batch primitive, whose `Create` op
            // keeps a name conflict an error instead of turning it into a
            // silent overwrite.
            return classify(create_batch(call.api(), &ops).await);
        }
        let stored = classify(call.api().docstore_apply_scoped(&ops, scope.as_ref()).await)?;
        Ok(align_apply_result(&ops, stored))
    }

    async fn count(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        query: wit_data::Query,
    ) -> Result<u64, WitError> {
        let query = ListDocsQuery::from_wit(query);
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(call.api().docstore_count(&doctype, &query).await)
    }

    async fn aggregate(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        query: wit_data::Query,
        group_by: Vec<String>,
        aggregates: Vec<wit_data::AggregateSpec>,
    ) -> Result<Vec<wit_data::AggregateRow>, WitError> {
        let query = ListDocsQuery::from_wit(query);
        let aggregates: Vec<DocAggregateSpec> = aggregates
            .into_iter()
            .map(DocAggregateSpec::from_wit)
            .collect();
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .docstore_aggregate(&doctype, &query, &group_by, &aggregates)
                .await,
        )
        .map(|rows| rows.into_iter().map(Into::into).collect())
    }

    async fn next_name(
        accessor: &wasmtime::component::Accessor<T, Self>,
        series: String,
    ) -> Result<String, WitError> {
        // A series allocates a number; it does not read a document.
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreWrite)?;
            Ok(state.call())
        })?;
        classify(call.api().naming_next(&series).await)
    }

    async fn rename(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        name: String,
        new_name: String,
    ) -> Result<wit_data::Document, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreWrite)?;
            Ok(state.call())
        })?;
        classify(call.api().docstore_rename(&doctype, &name, &new_name).await)
            .map(DocRecord::into_wit)
    }

    async fn set_status(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
        name: String,
        action: wit_data::Docstatus,
    ) -> Result<wit_data::Document, WitError> {
        let action = match action {
            wit_data::Docstatus::Submit => "submit",
            wit_data::Docstatus::Cancel => "cancel",
            wit_data::Docstatus::Amend => "amend",
        };
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreWrite)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .docstore_set_docstatus(&doctype, &name, action)
                .await,
        )
        .map(DocRecord::into_wit)
    }

    async fn meta(
        accessor: &wasmtime::component::Accessor<T, Self>,
        doctype: String,
    ) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(call.api().docstore_doctype_json(&doctype).await)
    }

    async fn field_types(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<Vec<String>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        Ok(call.api().field_types().await)
    }

    async fn doctypes(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<Vec<String>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DocstoreRead)?;
            Ok(state.call())
        })?;
        classify(call.api().schema_list_doctypes().await)
    }

    async fn call(
        accessor: &wasmtime::component::Accessor<T, Self>,
        name: String,
        params: String,
    ) -> Result<String, WitError> {
        // No capability of its own: the resolver refuses a name the calling app
        // does not override, and the ambient user is the one the outer
        // `handle-request` already runs as, so `super` cannot escalate.
        let Some(resolver) = crate::host::globals::method_resolver() else {
            return Err(WitError::NotFound(
                "this host has no API method chain".to_string(),
            ));
        };
        let call = with_state(accessor, |state| state.call());
        classify(resolver.call_next(call.plugin(), &name, &params).await)
    }
}

// -- helpers ----------------------------------------------------------------

/// Environment override for the idempotency ledger TTL, in seconds.
const APP_COMMAND_TTL_ENV: &str = "FERRIS_APP_COMMAND_TTL_SECS";

fn app_command_ttl_seconds() -> i64 {
    std::env::var(APP_COMMAND_TTL_ENV)
        .ok()
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .filter(|seconds| *seconds > 0)
        .unwrap_or(ferris_document::DEFAULT_APP_COMMAND_TTL_SECONDS)
}

/// Resolve the calling app, the key and a canonical hash of the ops into the
/// engine's idempotency scope.
///
/// The hash covers the whole op list (including every `expected-version`), so
/// reusing a key for a different command is a conflict rather than a replay of
/// the wrong result. The key is a database column (`VARCHAR(255)`), so an
/// oversized value is refused at the boundary instead of being truncated by a
/// backend.
fn app_command_scope(
    call: &super::Call,
    key: String,
    ops: &[DocOp],
) -> Result<AppCommandScope, WitError> {
    if key.is_empty() {
        return Err(bridge(BridgeError::Invalid(
            "`data.apply` idempotency key must not be empty".to_string(),
        )));
    }
    if key.len() > 255 {
        return Err(bridge(BridgeError::Invalid(
            "`data.apply` idempotency key must be at most 255 bytes".to_string(),
        )));
    }
    let payload = serde_json::to_vec(ops)
        .map_err(|error| WitError::Internal(format!("cannot hash the apply payload: {error}")))?;
    Ok(AppCommandScope {
        app: call.plugin().to_string(),
        key,
        payload_hash: ferris_core::crypto::sha256_hex(&payload),
        ttl_seconds: app_command_ttl_seconds(),
    })
}

/// The JSON body of a write, or the typed error that names the op.
fn require_data(op: &DocOp) -> Result<&str, BridgeError> {
    op.data.as_deref().ok_or_else(|| {
        BridgeError::Unsupported(format!(
            "data.write `{}` on `{}` requires `data`",
            op.kind, op.doctype
        ))
    })
}

/// A create-only batch: one transaction over one `DocType`, positional result.
async fn create_batch(
    api: &std::sync::Arc<dyn HostApi>,
    ops: &[DocOp],
) -> anyhow::Result<Vec<Option<wit_data::Document>>> {
    let Some(first) = ops.first() else {
        return Ok(Vec::new());
    };
    if ops.iter().any(|op| op.doctype != first.doctype) {
        return Err(BridgeError::unsupported(
            "data.apply with creates spanning more than one DocType",
        ));
    }
    let all_silent = ops
        .iter()
        .all(|op| op.disposition == WriteDisposition::Silent);
    if !all_silent
        && ops
            .iter()
            .any(|op| op.disposition == WriteDisposition::Silent)
    {
        // A create-only batch is one `create_bulk` with one context; mixing
        // dispositions would either leak events the caller silenced or
        // suppress events it asked for. Refuse the ambiguity instead of
        // silently picking one.
        return Err(BridgeError::unsupported(
            "data.apply cannot mix `write-disposition.silent` and \
             `emit-events` in a create-only batch",
        ));
    }
    let records: Vec<String> = ops
        .iter()
        .map(|op| require_data(op).map(str::to_string))
        .collect::<Result<_, BridgeError>>()?;
    let stored = if all_silent {
        api.docstore_bulk_create_no_events(&first.doctype, &records)
            .await?
    } else {
        api.docstore_bulk_create(&first.doctype, &records).await?
    };
    Ok(stored.into_iter().map(|doc| Some(doc.into_wit())).collect())
}

/// Put an `apply` result back in op order: a `delete` contributes `none`.
pub(super) fn align_apply_result(
    ops: &[DocOp],
    stored: Vec<DocRecord>,
) -> Vec<Option<wit_data::Document>> {
    let mut written = stored.into_iter();
    let mut out = Vec::with_capacity(ops.len());
    for op in ops {
        if op.kind == "delete" {
            out.push(None);
        } else {
            out.push(written.next().map(DocRecord::into_wit));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The wire contract is positional: a `delete` contributes `none` instead
    /// of shifting the documents that follow it.
    #[test]
    fn an_apply_result_stays_positional_across_deletes() {
        let ops = vec![
            DocOp {
                kind: "update".into(),
                doctype: "Task".into(),
                name: "T-1".into(),
                data: Some("{}".into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
            DocOp {
                kind: "delete".into(),
                doctype: "Task".into(),
                name: "T-2".into(),
                data: None,
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
            DocOp {
                kind: "upsert".into(),
                doctype: "Task".into(),
                name: String::new(),
                data: Some("{}".into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
        ];
        let stored = vec![
            DocRecord {
                name: "T-1".into(),
                doctype: "Task".into(),
                owner: "u".into(),
                docstatus: "draft".into(),
                data: "{}".into(),
            },
            DocRecord {
                name: "T-3".into(),
                doctype: "Task".into(),
                owner: "u".into(),
                docstatus: "draft".into(),
                data: "{}".into(),
            },
        ];
        let aligned = align_apply_result(&ops, stored);
        assert_eq!(aligned.len(), 3);
        assert_eq!(
            aligned[0].as_ref().map(|doc| doc.name.as_str()),
            Some("T-1")
        );
        assert!(aligned[1].is_none(), "a delete has no document");
        assert_eq!(
            aligned[2].as_ref().map(|doc| doc.name.as_str()),
            Some("T-3")
        );
    }
}
