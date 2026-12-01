//! `search.query`: the bounded global search as a base method.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler, desk::run_search};
use ferris_core::{Result, Value};

use super::{SEARCH_METHOD, current_user, from_params};

#[derive(Debug, serde::Deserialize)]
struct SearchParams {
    #[serde(default)]
    q: String,
    #[serde(default)]
    limit: Option<usize>,
}

struct SearchMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for SearchMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: SearchParams = from_params(&params, SEARCH_METHOD)?;
        let _user = current_user(SEARCH_METHOD)?;
        Ok(Value::Array(
            run_search(&self.api.pool, &params.q, params.limit).await?,
        ))
    }
}

pub(super) fn handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(SearchMethod { api: api.clone() })
}
