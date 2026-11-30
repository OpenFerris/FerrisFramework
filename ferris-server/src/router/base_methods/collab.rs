//! `collab.*`: comments, shares, assignments and attachments on one document.
//!
//! Each handler reuses the same store and the same permission gate as the
//! `/api/engagement` routes: `Read` for comments/listing, `Write` for
//! assignments and attachments, and `Share` for the share list.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{
    ApiState, MethodHandler,
    store::{DocStore, ensure_shareable, ensure_writable, validate_doctype, validate_name},
};
use ferris_core::{Result, Value};
use ferris_document::{
    AssignmentStore, AttachmentStore, CommentStore, DocShare, ShareManager, SharePermission,
};
use serde_json::json;

use super::{
    COLLAB_ASSIGN_METHOD, COLLAB_ATTACHMENTS_METHOD, COLLAB_COMMENT_METHOD, COLLAB_COMMENTS_METHOD,
    COLLAB_SHARE_METHOD, current_user, from_params, invalid, to_value,
};

async fn guard_read(api: &ApiState, doctype: &str, name: &str) -> Result<()> {
    validate_doctype(doctype)?;
    validate_name(name)?;
    DocStore::get(&api.pool, doctype, name).await.map(|_| ())
}

#[derive(Debug, serde::Deserialize)]
struct CommentParams {
    doctype: String,
    name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    parent: Option<String>,
}

struct CommentMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for CommentMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: CommentParams = from_params(&params, COLLAB_COMMENT_METHOD)?;
        let user = current_user(COLLAB_COMMENT_METHOD)?;
        guard_read(&self.api, &params.doctype, &params.name).await?;
        let comment = CommentStore::new(self.api.pool.clone())
            .add(
                &params.doctype,
                &params.name,
                &user.id,
                &params.body,
                params.parent.as_deref(),
            )
            .await?;
        to_value(&comment)
    }
}

#[derive(Debug, serde::Deserialize)]
struct DocParams {
    doctype: String,
    name: String,
}

struct CommentsMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for CommentsMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: DocParams = from_params(&params, COLLAB_COMMENTS_METHOD)?;
        let _user = current_user(COLLAB_COMMENTS_METHOD)?;
        guard_read(&self.api, &params.doctype, &params.name).await?;
        let comments = CommentStore::new(self.api.pool.clone())
            .list(&params.doctype, &params.name)
            .await?;
        to_value(&comments)
    }
}

#[derive(Debug, serde::Deserialize)]
struct ShareParams {
    doctype: String,
    name: String,
    user: String,
    #[serde(default)]
    read: bool,
    #[serde(default)]
    write: bool,
    #[serde(default)]
    share: bool,
}

struct ShareMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for ShareMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: ShareParams = from_params(&params, COLLAB_SHARE_METHOD)?;
        let caller = current_user(COLLAB_SHARE_METHOD)?;
        validate_doctype(&params.doctype)?;
        validate_name(&params.name)?;
        ensure_shareable(&self.api.pool, &params.doctype, &params.name).await?;
        let mut permissions = Vec::new();
        if params.read {
            permissions.push(SharePermission::Read);
        }
        if params.write {
            permissions.push(SharePermission::Write);
        }
        if params.share {
            permissions.push(SharePermission::Share);
        }
        if permissions.is_empty() {
            permissions.push(SharePermission::Read);
        }
        let manager = ShareManager::with_db(self.api.pool.clone());
        manager.init().await?;
        let share: DocShare = manager
            .share(
                &params.doctype,
                &params.name,
                &params.user,
                permissions,
                &caller.id,
            )
            .await?;
        to_value(&share)
    }
}

#[derive(Debug, serde::Deserialize)]
struct AssignParams {
    doctype: String,
    name: String,
    user: String,
}

struct AssignMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for AssignMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: AssignParams = from_params(&params, COLLAB_ASSIGN_METHOD)?;
        let caller = current_user(COLLAB_ASSIGN_METHOD)?;
        validate_doctype(&params.doctype)?;
        validate_name(&params.name)?;
        ensure_writable(&self.api.pool, &params.doctype, &params.name).await?;
        let assignment = AssignmentStore::new(self.api.pool.clone())
            .assign(&params.doctype, &params.name, &params.user, &caller.id)
            .await?;
        to_value(&assignment)
    }
}

#[derive(Debug, serde::Deserialize)]
struct AttachmentParams {
    doctype: String,
    name: String,
    /// `list` (default), `add` or `remove`.
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    file_name: Option<String>,
    #[serde(default)]
    file_url: Option<String>,
    #[serde(default)]
    file_size: Option<u64>,
}

struct AttachmentsMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for AttachmentsMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: AttachmentParams = from_params(&params, COLLAB_ATTACHMENTS_METHOD)?;
        let user = current_user(COLLAB_ATTACHMENTS_METHOD)?;
        validate_doctype(&params.doctype)?;
        validate_name(&params.name)?;
        let action = params.action.as_deref().unwrap_or_else(|| {
            if params.id.is_some() {
                "remove"
            } else if params.file_url.is_some() {
                "add"
            } else {
                "list"
            }
        });
        let store = AttachmentStore::new(self.api.pool.clone());
        match action {
            "list" => {
                guard_read(&self.api, &params.doctype, &params.name).await?;
                let rows = store.list(&params.doctype, &params.name).await?;
                to_value(&rows)
            }
            "add" => {
                ensure_writable(&self.api.pool, &params.doctype, &params.name).await?;
                let file_url = params
                    .file_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| invalid("`file_url` is required to add an attachment"))?;
                let file_name = params.file_name.as_deref().unwrap_or(file_url);
                let attachment = store
                    .add(
                        &params.doctype,
                        &params.name,
                        &user.id,
                        file_name,
                        file_url,
                        params.file_size.unwrap_or(0),
                    )
                    .await?;
                to_value(&attachment)
            }
            "remove" => {
                ensure_writable(&self.api.pool, &params.doctype, &params.name).await?;
                let id = params
                    .id
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| invalid("`id` is required to remove an attachment"))?;
                store.remove(&params.doctype, &params.name, id).await?;
                Ok(Value::from_json(json!({ "removed": true, "id": id })))
            }
            other => Err(invalid(format!(
                "unknown attachment action `{other}`; expected list, add or remove"
            ))),
        }
    }
}

pub(super) fn comment_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(CommentMethod { api: api.clone() })
}

pub(super) fn comments_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(CommentsMethod { api: api.clone() })
}

pub(super) fn share_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(ShareMethod { api: api.clone() })
}

pub(super) fn assign_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(AssignMethod { api: api.clone() })
}

pub(super) fn attachments_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(AttachmentsMethod { api: api.clone() })
}
