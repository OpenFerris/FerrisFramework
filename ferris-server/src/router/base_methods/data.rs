//! `data.*`: the bulk runners, one document's version history/activity and the
//! mediated restore behind the Desk surfaces.
//!
//! These are bases: an app reaches them with `data::call-method(name, params)`
//! and may replace one by declaring it with `overrides`. Versioning and
//! activity stay engine-owned — the handlers delegate to the same functions the
//! HTTP routes use, so there is one version writer and one timeline.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{
    ApiState, MethodHandler, activity,
    data::{
        ExportQuery, ImportRequest, authorize_data_action, collect_export_filtered, run_import,
    },
    router::{history, restore_at},
};
use ferris_core::permissions::Permission;
use ferris_core::{Error, Result, ValidationError, Value};
use serde_json::json;

use super::{
    DATA_ACTIVITY_METHOD, DATA_EXPORT_METHOD, DATA_IMPORT_METHOD, DATA_RESTORE_METHOD,
    DATA_VERSIONS_METHOD, current_user, from_params, to_value,
};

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

#[derive(Debug, serde::Deserialize)]
struct VersionParams {
    doctype: String,
    name: String,
}

struct DataVersionsMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for DataVersionsMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: VersionParams = from_params(&params, DATA_VERSIONS_METHOD)?;
        let _user = current_user(DATA_VERSIONS_METHOD)?;
        // Same read gate, field redaction and `can_write` affordance as
        // `GET /api/resource/{doctype}/{name}/versions`.
        let history = history(&self.api.pool, &params.doctype, &params.name).await?;
        to_value(&history)
    }
}

#[derive(Debug, serde::Deserialize)]
struct RestoreParams {
    doctype: String,
    name: String,
    version: u32,
}

struct DataRestoreMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for DataRestoreMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: RestoreParams = from_params(&params, DATA_RESTORE_METHOD)?;
        let _user = current_user(DATA_RESTORE_METHOD)?;
        // The engine applies `Write`, filters the snapshot and records the new
        // version; this handler never writes `tab_version` itself.
        let result = restore_at(
            &self.api.pool,
            &params.doctype,
            &params.name,
            params.version,
        )
        .await?;
        to_value(&result)
    }
}

#[derive(Debug, serde::Deserialize)]
struct ActivityParams {
    doctype: String,
    name: String,
}

struct DataActivityMethod {
    api: ApiState,
}

#[async_trait]
impl MethodHandler for DataActivityMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let params: ActivityParams = from_params(&params, DATA_ACTIVITY_METHOD)?;
        let _user = current_user(DATA_ACTIVITY_METHOD)?;
        // Same `Read` gate and read-only/virtual field filter as
        // `GET /api/activity/{doctype}/{name}`.
        let entries = activity::feed(&self.api.pool, &params.doctype, &params.name).await?;
        to_value(&entries)
    }
}

pub(super) fn export_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataExportMethod { api: api.clone() })
}

pub(super) fn import_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataImportMethod { api: api.clone() })
}

pub(super) fn versions_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataVersionsMethod { api: api.clone() })
}

pub(super) fn restore_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataRestoreMethod { api: api.clone() })
}

pub(super) fn activity_handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(DataActivityMethod { api: api.clone() })
}
