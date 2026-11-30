//! `data.export` / `data.import`: the bulk data runners behind `Export` and
//! `Import`.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{
    ApiState, MethodHandler,
    data::{
        ExportQuery, ImportRequest, authorize_data_action, collect_export_filtered, run_import,
    },
};
use ferris_core::permissions::Permission;
use ferris_core::{Error, Result, ValidationError, Value};
use serde_json::json;

use super::{DATA_EXPORT_METHOD, DATA_IMPORT_METHOD, current_user, from_params, to_value};

#[derive(Debug, serde::Deserialize)]
struct ExportParams {
    doctype: String,
    #[serde(flatten)]
    query: ExportQuery,
}

struct DataExportMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for DataExportMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: ExportParams = from_params(&params, DATA_EXPORT_METHOD)?;
        let user = current_user(DATA_EXPORT_METHOD)?;
        authorize_data_action(&self.api.pool, &user, &params.doctype, Permission::Export).await?;
        let format = params.query.format.as_deref().unwrap_or("csv");
        if !matches!(format, "csv" | "json") {
            return Err(Error::Validation(ValidationError::InvalidValue {
                field: "format".to_string(),
                message: format!("expected \"csv\" or \"json\", got {format:?}"),
            }));
        }
        let data = collect_export_filtered(&self.api.pool, &params.doctype, &params.query).await?;
        let mut out = serde_json::Map::new();
        out.insert("format".to_string(), json!(format));
        out.insert("columns".to_string(), serde_json::to_value(&data.columns)?);
        out.insert("rows".to_string(), serde_json::to_value(&data.rows)?);
        if format == "csv" {
            out.insert(
                "csv".to_string(),
                json!(ferris_api::data::to_csv(&data.columns, &data.rows)),
            );
        }
        Ok(Value::from_json(serde_json::Value::Object(out)))
    }
}

#[derive(Debug, serde::Deserialize)]
struct ImportParams {
    doctype: String,
    #[serde(flatten)]
    request: ImportRequest,
}

struct DataImportMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for DataImportMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: ImportParams = from_params(&params, DATA_IMPORT_METHOD)?;
        let user = current_user(DATA_IMPORT_METHOD)?;
        authorize_data_action(&self.api.pool, &user, &params.doctype, Permission::Import).await?;
        let report = run_import(&self.api.pool, &params.doctype, &params.request).await?;
        to_value(&report)
    }
}

pub(super) fn export_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataExportMethod { api: api.clone() })
}

pub(super) fn import_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataImportMethod { api: api.clone() })
}
