//! `docstore` interface of [`HostApi`](crate::host::HostApi).

use super::RealHostApi;
use super::aggregate::{AggregateAcc, default_aggregate_alias};
use super::query::{MAX_RANGE_ROWS, cell_value};
use crate::host::{
    DocAggregateRow, DocAggregateSpec, DocOp, DocRecord, HostError, ListDocsQuery,
    WriteDisposition, classify_host_error,
};
use anyhow::Result;
use ferris_core::Value;
use ferris_document::AppCommandScope;
use ferris_document::engine::{ApplyKind, ApplyOp};
use ferris_schema::contract::ListRequest;
use std::collections::HashMap;

impl RealHostApi {
    /// Create-or-update by `name`, idempotent: try `create` first and, when the
    /// name already exists, update the same row with the same body. The
    /// create-first order keeps the happy path a single write; the conflict
    /// fallback is the retry an ingest would otherwise have to implement
    /// (get → create → update) in the guest. `suppress_events` is the
    /// `write-no-events` reentrancy guard.
    async fn upsert_impl(
        &self,
        doctype: &str,
        data: &str,
        suppress_events: bool,
    ) -> Result<DocRecord> {
        let value: Value = serde_json::from_str(data)?;
        let name = value
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let meta = ferris_schema::registry::get_doctype(doctype);
        let mut ctx = self.doc_context(doctype, meta.as_deref());
        ctx.suppress_events = suppress_events;

        let stored = match self.engine.create(&ctx, value.clone()).await {
            Ok(stored) => stored,
            Err(ferris_core::Error::Document(ferris_core::DocumentError::AlreadyExists {
                ..
            })) => {
                if name.is_empty() {
                    // `create` only reports a name conflict when the body
                    // carried one; an empty name that conflicts is a host
                    // invariant break, not something to guess around.
                    anyhow::bail!("upsert conflict without a document name");
                }
                self.engine.update(&ctx, &name, value).await?
            }
            Err(e) => return Err(e.into()),
        };
        Ok(Self::record_from_value(doctype, &stored))
    }
}

/// The JSON body of an `upsert`/`update` `docstore::apply` op. Absent or
/// malformed data is a typed error, so a batch cannot silently skip a write it
/// was asked to perform.
fn op_data(op: &DocOp) -> Result<Value> {
    let raw = op
        .data
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("`{}` op on `{}` requires `data`", op.kind, op.doctype))?;
    Ok(serde_json::from_str(raw)?)
}

impl RealHostApi {
    // -- docstore -----------------------------------------------------------

    pub(super) async fn docstore_list(
        &self,
        doctype: &str,
        query: &ListDocsQuery,
    ) -> Result<Vec<DocRecord>> {
        // The advanced fields have one implementation: the structural
        // `ListRequest` runner the REST route and the Desk already use. A query
        // with neither keeps the historical engine path, unchanged for existing
        // guests (`ne`/`between` included).
        if query.has_advanced_list() {
            let request = query.to_list_request()?;
            let response = self.list_requested_ambient(doctype, &request).await?;
            return Ok(response
                .data
                .iter()
                .map(|value| Self::doc_record(value, doctype, query.fields.as_deref()))
                .collect());
        }
        let (documents, _) = self.query_documents(doctype, query, true, false).await?;
        Ok(documents
            .iter()
            .map(|value| Self::doc_record(value, doctype, query.fields.as_deref()))
            .collect())
    }

    /// `DocStore::list_requested` bound to the ambient plugin identity.
    ///
    /// The store reads the task's user, so the bridge binds exactly the identity
    /// the guest sees (`User::guest` when the operation is anonymous): an outer
    /// request scope must never widen a plugin call.
    async fn list_requested_ambient(
        &self,
        doctype: &str,
        request: &ListRequest,
    ) -> Result<ferris_api::ListResponse<Value>> {
        let current = self.current_user();
        let user_id = current.as_ref().map(|user| user.id.clone());
        let ambient = current.unwrap_or_else(ferris_auth::user::User::guest);
        // The list runner owns a large future (metadata, planning, engine);
        // box it so it does not sit on the bridge's stack for the whole call.
        Box::pin(ferris_document::with_user(Some(ambient), async {
            ferris_api::DocStore::list_requested(&self.pool, doctype, request, user_id.as_deref())
                .await
        }))
        .await
        .map_err(anyhow::Error::from)
    }

    /// Advanced list: the JSON body of `POST /api/resource/{doctype}/list` in,
    /// that route's JSON response envelope out.
    ///
    /// The call is delegated to [`ferris_api::DocStore::list_requested`], the
    /// one list runner the REST route and the Desk use, so OR groups, `search`,
    /// ordering and pagination have one implementation and one permission
    /// policy.
    pub(super) async fn docstore_list_json(&self, doctype: &str, request: &str) -> Result<String> {
        let request: ListRequest = serde_json::from_str(request).map_err(|error| {
            anyhow::Error::new(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(format!(
                    "invalid list request JSON: {error}"
                )),
            ))
        })?;
        let response = self.list_requested_ambient(doctype, &request).await?;
        // One serialization of the whole envelope: the rows inside `data` are
        // not re-encoded individually, and the wire shape is the route's.
        Ok(serde_json::to_string(&response)?)
    }

    pub(super) async fn docstore_get(&self, doctype: &str, name: &str) -> Result<DocRecord> {
        let meta = ferris_schema::registry::get_doctype(doctype);
        let ctx = self.doc_context(doctype, meta.as_deref());
        let value = self.engine.get(&ctx, name).await?;
        let obj = value.as_object().cloned().unwrap_or_default();
        // Read-back canónico: el engine persiste el blob con claves ordenadas y
        // la comparación exacta del plugin (doc.data != data) solo es estable
        // si este re-serializado también las ordena. `serde_json::to_value`
        // deja un `Map` (ordenado) en cada nivel.
        let canonical: serde_json::Value = serde_json::to_value(&obj).unwrap_or_default();
        let data = serde_json::to_string(&canonical).unwrap_or_default();

        Ok(DocRecord {
            name: obj
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            doctype: doctype.to_string(),
            owner: obj
                .get("owner")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            docstatus: obj
                .get("docstatus")
                .and_then(|v| v.as_str())
                .unwrap_or("draft")
                .to_string(),
            data,
        })
    }

    pub(super) async fn docstore_get_many(
        &self,
        doctype: &str,
        names: &[String],
    ) -> Result<Vec<DocRecord>> {
        // A missing name is not an error for the batch read: `get` raises
        // `not-found`, which is exactly what a partially-known id set should
        // tolerate. Any other failure propagates.
        let mut docs = Vec::with_capacity(names.len());
        for name in names {
            match self.docstore_get(doctype, name).await {
                Ok(doc) => docs.push(doc),
                Err(e) => match classify_host_error(&e) {
                    HostError::NotFound(_) => {}
                    _ => return Err(e),
                },
            }
        }
        Ok(docs)
    }

    pub(super) async fn docstore_create(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.create_impl(doctype, data, false).await
    }

    /// `data.write` with `write-disposition.silent`: persist the row
    /// and stamp it normally, but never re-enter the guest's `doctype-event`
    /// handler. The create case used to ignore the disposition, so an app that
    /// created its own row in `silent` mode looped on the event.
    pub(super) async fn docstore_create_no_events(
        &self,
        doctype: &str,
        data: &str,
    ) -> Result<DocRecord> {
        self.create_impl(doctype, data, true).await
    }

    async fn create_impl(
        &self,
        doctype: &str,
        data: &str,
        suppress_events: bool,
    ) -> Result<DocRecord> {
        let value: Value = serde_json::from_str(data)?;
        let meta = ferris_schema::registry::get_doctype(doctype);
        let mut ctx = self.doc_context(doctype, meta.as_deref());
        ctx.suppress_events = suppress_events;

        // The engine's create future carries the whole write path (validation,
        // hooks, history). Box it so the state machine lives on the heap
        // instead of inside the host future the runtime polls on its worker
        // stack.
        let stored = Box::pin(self.engine.create(&ctx, value)).await?;
        Ok(Self::record_from_value(doctype, &stored))
    }

    /// Create-or-update by `name`, idempotent: try `create` first and, when the
    /// name already exists, update the same row with the same body. The
    /// create-first order keeps the happy path a single write; the conflict
    /// fallback is the retry an ingest would otherwise have to implement
    /// (get → create → update) in the guest.
    pub(super) async fn docstore_upsert(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.upsert_impl(doctype, data, false).await
    }

    /// `docstore::write-no-events`: the same create-then-update as `upsert`, but
    /// the engine context suppresses the plugin `doctype-event` forwarder so the
    /// guest never re-enters on the row it just wrote (reentrancy guard).
    pub(super) async fn docstore_write_no_events(
        &self,
        doctype: &str,
        data: &str,
    ) -> Result<DocRecord> {
        self.upsert_impl(doctype, data, true).await
    }

    /// Count the documents matching `query` without materialising the rows.
    /// Delegates to the same planner as [`Self::docstore_list`] but discards
    /// the page, so column-backed predicates become a single `COUNT(*)` and
    /// large telemetry windows never cross the plugin boundary.
    pub(super) async fn docstore_count(&self, doctype: &str, query: &ListDocsQuery) -> Result<u64> {
        // Advanced filters go through the same `ListRequest` runner as the
        // list: its `total` is the real count over what the caller may read,
        // not the size of a page.
        if query.has_advanced_list() {
            let mut request = query.to_list_request()?;
            request.limit_start = 0;
            request.limit_page_length = 1;
            let response = self.list_requested_ambient(doctype, &request).await?;
            return Ok(response.total);
        }
        let (_, total) = self.query_documents(doctype, query, false, false).await?;
        Ok(total)
    }

    /// Group and aggregate the documents matching `query`.
    ///
    /// The candidate set is selected through the same planner as `docstore_list`
    /// (filters + ordering), so the semantics of a filter are identical; only
    /// the page is dropped. Aggregation runs host-side over the scan, bounded by
    /// `MAX_RANGE_ROWS` exactly like the `ne`/`between` list fallback, which
    /// keeps a million-row telemetry series from materialising.
    pub(super) async fn docstore_aggregate(
        &self,
        doctype: &str,
        query: &ListDocsQuery,
        group_by: &[String],
        aggregates: &[DocAggregateSpec],
    ) -> Result<Vec<DocAggregateRow>> {
        // Validate up front: a typo must be a typed validation error, not a
        // silently empty column.
        for spec in aggregates {
            if !matches!(spec.func.as_str(), "count" | "sum" | "avg" | "min" | "max") {
                anyhow::bail!(
                    "unknown aggregate `{}` (use count/sum/avg/min/max)",
                    spec.func
                );
            }
        }

        let mut scan = query.clone();
        scan.limit = Some(MAX_RANGE_ROWS);
        scan.offset = Some(0);
        scan.fields = None;
        let (documents, _) = self.query_documents(doctype, &scan, true, true).await?;

        // Accumulate per distinct group key, preserving first-seen order so the
        // result is deterministic (and mirrors the candidate ordering).
        let mut order: Vec<String> = Vec::new();
        let mut groups: HashMap<String, (Vec<(String, String)>, Vec<AggregateAcc>)> =
            HashMap::new();
        for doc in &documents {
            let key_pairs: Vec<(String, String)> = group_by
                .iter()
                .map(|field| (field.clone(), cell_value(doc, field)))
                .collect();
            let key = key_pairs
                .iter()
                .map(|(field, value)| format!("{field}={value}"))
                .collect::<Vec<_>>()
                .join("\u{1f}");
            if !groups.contains_key(&key) {
                order.push(key.clone());
                groups.insert(
                    key.clone(),
                    (
                        key_pairs,
                        aggregates.iter().map(AggregateAcc::new).collect(),
                    ),
                );
            }
            let (_, accs) = groups.get_mut(&key).expect("group was just inserted");
            for (acc, spec) in accs.iter_mut().zip(aggregates) {
                acc.observe(spec, doc);
            }
        }

        let mut rows = Vec::with_capacity(order.len());
        for key in order {
            let (group, accs) = groups.remove(&key).expect("group was inserted in order");
            let values = aggregates
                .iter()
                .zip(accs)
                .map(|(spec, acc)| {
                    let alias = spec
                        .alias
                        .clone()
                        .unwrap_or_else(|| default_aggregate_alias(spec));
                    (alias, acc.render(&spec.func))
                })
                .collect();
            rows.push(DocAggregateRow { group, values });
        }
        Ok(rows)
    }
    pub(super) async fn docstore_update(
        &self,
        doctype: &str,
        name: &str,
        data: &str,
    ) -> Result<DocRecord> {
        self.update_impl(doctype, name, data, false).await
    }

    /// `data.write` with `write-disposition.silent` for an update: the
    /// engine persists and stamps the row, but the plugin forwarder stays
    /// silent so the guest cannot re-enter on its own write.
    pub(super) async fn docstore_update_no_events(
        &self,
        doctype: &str,
        name: &str,
        data: &str,
    ) -> Result<DocRecord> {
        self.update_impl(doctype, name, data, true).await
    }

    async fn update_impl(
        &self,
        doctype: &str,
        name: &str,
        data: &str,
        suppress_events: bool,
    ) -> Result<DocRecord> {
        let value: Value = serde_json::from_str(data)?;
        let meta = ferris_schema::registry::get_doctype(doctype);
        let mut ctx = self.doc_context(doctype, meta.as_deref());
        ctx.suppress_events = suppress_events;

        let stored = self.engine.update(&ctx, name, value).await?;
        Ok(Self::record_from_value(doctype, &stored))
    }

    pub(super) async fn docstore_delete(&self, doctype: &str, name: &str) -> Result<()> {
        self.delete_impl(doctype, name, false).await
    }

    /// Silent delete: the row and its lifecycle hooks are unchanged, only the
    /// plugin forwarder is suppressed for this operation.
    pub(super) async fn docstore_delete_no_events(&self, doctype: &str, name: &str) -> Result<()> {
        self.delete_impl(doctype, name, true).await
    }

    async fn delete_impl(&self, doctype: &str, name: &str, suppress_events: bool) -> Result<()> {
        let meta = ferris_schema::registry::get_doctype(doctype);
        let mut ctx = self.doc_context(doctype, meta.as_deref());
        ctx.suppress_events = suppress_events;
        // Propagate the typed core error (`?`) so the boundary classifies a
        // missing row as `not-found` instead of flattening it to `internal`.
        self.engine.delete(&ctx, name).await?;
        Ok(())
    }

    pub(super) async fn docstore_bulk_create(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        self.bulk_create_impl(doctype, records, false).await
    }

    /// Create-only `data.apply` batch that asked for `write-disposition.silent`:
    /// one transaction, one suppressed context for the whole batch.
    pub(super) async fn docstore_bulk_create_no_events(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        self.bulk_create_impl(doctype, records, true).await
    }

    async fn bulk_create_impl(
        &self,
        doctype: &str,
        records: &[String],
        suppress_events: bool,
    ) -> Result<Vec<DocRecord>> {
        let meta = ferris_schema::registry::get_doctype(doctype);
        let mut ctx = self.doc_context(doctype, meta.as_deref());
        ctx.suppress_events = suppress_events;
        let values = records
            .iter()
            .map(|raw| serde_json::from_str::<Value>(raw))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        // One transaction for the whole batch (see `DocumentEngine::create_bulk`).
        let stored = self.engine.create_bulk(&ctx, values).await?;
        Ok(stored
            .into_iter()
            .map(|value| Self::record_from_value(doctype, &value))
            .collect())
    }

    /// Apply a batch of `create`/`upsert`/`update`/`delete`/`submit`/`cancel`
    /// writes as **one** transaction (see `DocumentEngine::apply`). Each op gets
    /// a context for its own `DocType`, so a single batch can span doctypes; any
    /// failing op rolls the whole batch back. A `submit`/`cancel` runs inside
    /// the same transaction, so a batch can create a document and transition it
    /// atomically. Returns the documents written by every non-delete op, in op
    /// order (`delete` ops contribute none).
    pub(super) async fn docstore_apply(&self, ops: &[DocOp]) -> Result<Vec<DocRecord>> {
        self.docstore_apply_scoped(ops, None).await
    }

    /// [`Self::docstore_apply`] with the guest's idempotency scope. `scope`
    /// is resolved by the bridge from the calling app, the caller's key and a
    /// hash of the ops; the engine writes the ledger row in the same
    /// transaction and replays a previous result instead of re-running.
    pub(super) async fn docstore_apply_scoped(
        &self,
        ops: &[DocOp],
        scope: Option<&AppCommandScope>,
    ) -> Result<Vec<DocRecord>> {
        // One registry lookup per op, kept alive for the whole batch: each
        // `ctx` borrows its own `DocType`'s declaration.
        let metas: Vec<Option<std::sync::Arc<ferris_schema::DoctypeMeta>>> = ops
            .iter()
            .map(|op| ferris_schema::registry::get_doctype(&op.doctype))
            .collect();
        let mut batch = Vec::with_capacity(ops.len());
        for (idx, op) in ops.iter().enumerate() {
            let op_kind = match op.kind.as_str() {
                "create" => ApplyKind::Create(op_data(op)?),
                "upsert" => ApplyKind::Upsert(op_data(op)?),
                "update" => ApplyKind::Update {
                    name: op.name.clone(),
                    data: op_data(op)?,
                },
                "delete" => ApplyKind::Delete {
                    name: op.name.clone(),
                },
                // A transition is identified by `name` alone; the bridge
                // rejects a body before the batch reaches this point.
                "submit" => ApplyKind::Submit {
                    name: op.name.clone(),
                },
                "cancel" => ApplyKind::Cancel {
                    name: op.name.clone(),
                },
                other => {
                    anyhow::bail!(
                        "unknown `apply` op `{other}` (use create/upsert/update/delete/submit/cancel)"
                    )
                }
            };
            let mut ctx = self.doc_context(&op.doctype, metas[idx].as_deref());
            // `write-disposition.silent` is the app's explicit opt-out of its
            // own handlers: the row is persisted and stamped, but no
            // `doctype-event` re-enters the guest for it.
            if op.disposition == WriteDisposition::Silent {
                ctx.suppress_events = true;
            }
            if let Some(expected) = op.expected_version.as_deref() {
                ctx = ctx.with_expected_version(expected);
            }
            batch.push(ApplyOp {
                ctx,
                op: op_kind,
                reference: op.reference.clone(),
            });
        }
        // `apply` keeps the batch, the transaction and the deferred after-hooks
        // in one state machine. Boxing it is deliberate: the host future is
        // polled on a tokio worker, and in a debug build this call is the one
        // that overflowed that stack after the commit (P0-2).
        let stored = match scope {
            Some(scope) => Box::pin(self.engine.apply_idempotent(batch, scope.clone())).await?,
            None => Box::pin(self.engine.apply(batch)).await?,
        };
        // `delete` ops contribute no document; walk the ops in step with the
        // returned docs so each record is labelled with its own DocType.
        let mut out = Vec::with_capacity(stored.len());
        let mut written = stored.into_iter();
        for op in ops {
            if op.kind == "delete" {
                continue;
            }
            let value = written
                .next()
                .ok_or_else(|| anyhow::anyhow!("apply returned fewer documents than writes"))?;
            out.push(Self::record_from_value(&op.doctype, &value));
        }
        Ok(out)
    }

    pub(super) async fn docstore_rename(
        &self,
        doctype: &str,
        name: &str,
        new_name: &str,
    ) -> Result<DocRecord> {
        let meta = ferris_schema::registry::get_doctype(doctype);
        let ctx = self.doc_context(doctype, meta.as_deref());
        let value = self.engine.rename(&ctx, name, new_name).await?;
        Ok(Self::record_from_value(doctype, &value))
    }

    pub(super) async fn docstore_set_docstatus(
        &self,
        doctype: &str,
        name: &str,
        action: &str,
    ) -> Result<DocRecord> {
        let meta = ferris_schema::registry::get_doctype(doctype);
        let ctx = self.doc_context(doctype, meta.as_deref());
        let value = match action {
            "submit" => {
                self.engine
                    .set_docstatus(&ctx, name, ferris_document::DocStatus::Submitted)
                    .await?
            }
            "cancel" => {
                self.engine
                    .set_docstatus(&ctx, name, ferris_document::DocStatus::Cancelled)
                    .await?
            }
            "amend" => self.engine.amend(&ctx, name).await?,
            other => anyhow::bail!(
                "unknown docstatus action `{other}` (expected submit, cancel or amend)"
            ),
        };
        Ok(Self::record_from_value(doctype, &value))
    }

    pub(super) async fn docstore_doctype_json(&self, doctype: &str) -> Result<String> {
        // Effective metadata: the app sees the same custom fields, property
        // setters and Custom DocPerm overrides the Desk does, not the compiled
        // shape with the site's customizations missing.
        let meta = ferris_schema::effective_meta(&self.pool, doctype)
            .await?
            .ok_or_else(|| anyhow::anyhow!("DocType `{doctype}` is not registered"))?;
        Ok(ferris_schema::dyn_meta_json(&self.pool, &meta).await?)
    }

    pub(super) fn field_types() -> Vec<String> {
        let mut names: Vec<String> = ferris_schema::fieldtype::FIELDTYPES
            .iter()
            .map(|name| (*name).to_string())
            .collect();
        names.sort();
        names
    }
}
