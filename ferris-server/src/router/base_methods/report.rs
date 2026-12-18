//! `report.list` / `report.run`: saved reports without an outbound HTTP call.
//!
//! Both methods call [`ferris_report::http`], the same engine behind
//! `GET /api/report` and `POST /api/report/{name}/run`. They add no SQL and no
//! second runner: `Report.allowed_roles`, the `Report` right on `ref_doctype`
//! and the engine's read-only guard are decided exactly where the HTTP routes
//! decide them. Neither the stored SQL nor a Script Report source is returned.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler};
use ferris_core::{Result, Value};

use super::{REPORT_LIST_METHOD, REPORT_RUN_METHOD, current_user, from_params, to_value};

/// `report.list`: `{}` or `{ "doctype"?: string }`.
#[derive(Debug, Default, serde::Deserialize)]
struct ListParams {
    /// Keep only the reports whose `ref_doctype` matches; omitted lists all.
    #[serde(default)]
    doctype: Option<String>,
}

struct ReportListMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for ReportListMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: ListParams = from_params(&params, REPORT_LIST_METHOD)?;
        let user = current_user(REPORT_LIST_METHOD)?;
        let reports = ferris_report::http::available_reports(&self.api.pool, &user).await?;
        let wanted = params
            .doctype
            .as_deref()
            .map(str::trim)
            .filter(|doctype| !doctype.is_empty());
        match wanted {
            Some(doctype) => Ok(Value::Array(
                reports
                    .into_iter()
                    .filter(|report| {
                        report.get("ref_doctype").and_then(Value::as_str) == Some(doctype)
                    })
                    .collect(),
            )),
            None => Ok(Value::Array(reports)),
        }
    }
}

/// `report.run`: `{ "name": string, "filters"?: object }`.
#[derive(Debug, serde::Deserialize)]
struct RunParams {
    /// The saved `Report` name.
    name: String,
    /// Values for the query's `:placeholders`; undeclared keys are rejected.
    #[serde(default)]
    filters: Option<Value>,
}

struct ReportRunMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for ReportRunMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: RunParams = from_params(&params, REPORT_RUN_METHOD)?;
        let user = current_user(REPORT_RUN_METHOD)?;
        let filters = params.filters.unwrap_or_else(empty_filters);
        let result =
            ferris_report::http::run_report(&self.api.pool, &user, &params.name, &filters).await?;
        to_value(&result)
    }
}

fn empty_filters() -> Value {
    Value::from_json(serde_json::json!({}))
}

pub(super) fn list_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(ReportListMethod { api: api.clone() })
}

pub(super) fn run_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(ReportRunMethod { api: api.clone() })
}
