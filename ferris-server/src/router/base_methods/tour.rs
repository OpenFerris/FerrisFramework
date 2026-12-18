//! `tour.list`: the guided tours declared for a DocType.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler, form_tours};
use ferris_core::{Result, Value};
use serde_json::json;

use super::{TOUR_LIST_METHOD, current_user, from_params};

#[derive(Debug, serde::Deserialize)]
struct TourParams {
    doctype: String,
}

struct TourListMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for TourListMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: TourParams = from_params(&params, TOUR_LIST_METHOD)?;
        let _user = current_user(TOUR_LIST_METHOD)?;
        let tours = form_tours::tours(&self.api.pool, &params.doctype).await?;
        Ok(Value::from_json(json!({ "tours": tours })))
    }
}

pub(super) fn handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(TourListMethod { api: api.clone() })
}
