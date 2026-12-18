//! The `/api/method/script.<name>` handler.

use std::sync::{Arc, PoisonError, RwLock};

use ferris_api::method::MethodHandler;
use ferris_core::{DocumentError, Error, JobError, Result, Value};
use ferris_script::ScriptEngine;

use super::catalog::{ScriptType, ServerScript};

/// One API-type `Server Script` exposed as a method.
///
/// The handler holds the shared snapshot, not the catalogue: the registry is
/// owned by the catalogue, so an `Arc<ScriptCatalog>` here would be a cycle.
pub struct ScriptMethod {
    owner: String,
    script_name: String,
    engine: ScriptEngine,
    scripts: Arc<RwLock<Arc<Vec<ServerScript>>>>,
}

impl ScriptMethod {
    pub fn new(
        document: &str,
        script_name: String,
        engine: ScriptEngine,
        scripts: Arc<RwLock<Arc<Vec<ServerScript>>>>,
    ) -> Self {
        Self {
            owner: format!("server-script:{document}"),
            script_name,
            engine,
            scripts,
        }
    }

    fn current(&self) -> Option<ServerScript> {
        let snapshot = Arc::clone(&self.scripts.read().unwrap_or_else(PoisonError::into_inner));
        snapshot
            .iter()
            .find(|script| {
                script.script_type == ScriptType::Api && script.script_name == self.script_name
            })
            .cloned()
    }
}

#[async_trait::async_trait]
impl MethodHandler for ScriptMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let script = self.current().ok_or_else(|| {
            Error::Document(DocumentError::NotFound {
                doctype: "Server Script".to_string(),
                name: self.script_name.clone(),
            })
        })?;
        let engine = self.engine.clone();
        let name = script.script_name.clone();
        let outcome =
            tokio::task::spawn_blocking(move || engine.run_value(&script.script, &params))
                .await
                .map_err(|error| {
                    Error::Job(JobError::Failed(format!(
                        "server script `{name}` task failed: {error}"
                    )))
                })??;
        for log in &outcome.logs {
            tracing::debug!(script = %self.script_name, %log, "server script log");
        }
        Ok(outcome.value)
    }

    fn owner(&self) -> Option<&str> {
        Some(&self.owner)
    }
}
