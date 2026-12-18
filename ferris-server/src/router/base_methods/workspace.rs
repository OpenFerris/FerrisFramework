//! `workspace.list` / `workspace.get`: the pages the caller may see.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler, desk::workspace_module_page_for, workspace_store};
use ferris_core::{DocumentError, Error, Result, Value};

use super::{WORKSPACE_GET_METHOD, WORKSPACE_LIST_METHOD, current_user, from_params, to_value};

struct WorkspaceListMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for WorkspaceListMethod {
    async fn call(&self, _params: Value) -> Result<Value> {
        let user = current_user(WORKSPACE_LIST_METHOD)?;
        // The feed hides `is_hidden` rows; a hidden page is still reachable by
        // name through `workspace.get`.
        let pages = workspace_store::load_pages_for(&self.api.pool, Some(&user), false).await?;
        let mut out = Vec::with_capacity(pages.len());
        for page in &pages {
            out.push(to_value(&workspace_module_page_for(page, Some(&user)))?);
        }
        Ok(Value::Array(out))
    }
}

#[derive(Debug, serde::Deserialize)]
struct WorkspaceGetParams {
    name: String,
}

struct WorkspaceGetMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for WorkspaceGetMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: WorkspaceGetParams = from_params(&params, WORKSPACE_GET_METHOD)?;
        let user = current_user(WORKSPACE_GET_METHOD)?;
        let page = workspace_store::load_page(&self.api.pool, &params.name, Some(&user))
            .await?
            .ok_or_else(|| {
                Error::Document(DocumentError::NotFound {
                    doctype: "Workspace".to_string(),
                    name: params.name.clone(),
                })
            })?;
        to_value(&workspace_module_page_for(&page, Some(&user)))
    }
}

pub(super) fn list_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(WorkspaceListMethod { api: api.clone() })
}

pub(super) fn get_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(WorkspaceGetMethod { api: api.clone() })
}
