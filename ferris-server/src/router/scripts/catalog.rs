//! The in-memory catalogue of enabled scripts and its document reads.
//!
//! Reads use the document engine in system context. `Server Script` and
//! `Client Script` are administrator-authored rows; making the read depend on
//! the caller would mean a hook could silently stop running because a role
//! changed.

use std::collections::HashMap;
use std::sync::{Arc, PoisonError, RwLock};

use ferris_api::method::MethodRegistry;
use ferris_core::{DocumentError, Error, Result, Value};
use ferris_db::Db;
use ferris_document::{DocumentEngine, EngineContext, ListQuery};

use crate::router::scripts::{CLIENT_SCRIPT, SERVER_SCRIPT, method::ScriptMethod};

use ferris_script::ScriptEngine;

/// One enabled `Server Script` row, reduced to what execution needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerScript {
    /// Document name, used in errors.
    pub name: String,
    pub script_name: String,
    pub script_type: ScriptType,
    pub event_type: String,
    pub reference_doctype: String,
    pub script: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptType {
    DocTypeEvent,
    Api,
}

impl ServerScript {
    fn is_api(&self) -> bool {
        self.script_type == ScriptType::Api
    }
}

/// One enabled `Client Script` row handed to the browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientScript {
    pub name: String,
    pub script: String,
}

/// Enabled scripts, replaced as a unit on reload.
///
/// The snapshot is an `Arc` so a request clones the current list and drops the
/// lock before running anything. `reload` builds the new list first, then swaps
/// it; a failed read keeps the previous snapshot in place.
pub struct ScriptCatalog {
    pool: Db,
    methods: MethodRegistry,
    engine: ScriptEngine,
    scripts: Arc<RwLock<Arc<Vec<ServerScript>>>>,
}

impl std::fmt::Debug for ScriptCatalog {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ScriptCatalog")
            .field("scripts", &self.snapshot().len())
            .finish_non_exhaustive()
    }
}

impl ScriptCatalog {
    pub fn new(pool: Db, methods: MethodRegistry) -> Self {
        Self {
            pool,
            methods,
            engine: ScriptEngine::new(),
            scripts: Arc::new(RwLock::new(Arc::new(Vec::new()))),
        }
    }

    /// Re-read every enabled `Server Script` row in system context.
    ///
    /// # Errors
    ///
    /// A document-engine error. The previous snapshot is left untouched.
    #[allow(clippy::result_large_err)] // crate-wide `Error`; boxing it would leak into every hook.
    pub(crate) async fn reload(self: &Arc<Self>) -> Result<()> {
        let Some(meta) = ferris_api::store::effective_meta(&self.pool, SERVER_SCRIPT).await? else {
            return Err(Error::Document(DocumentError::NotFound {
                doctype: "DocType".to_string(),
                name: SERVER_SCRIPT.to_string(),
            }));
        };
        let mut ctx = system_ctx(SERVER_SCRIPT);
        ctx.meta = Some(&meta);
        let query = ListQuery {
            // A catalogue is expected to be small; a cap keeps a pathological
            // table from being loaded into every request.
            limit: Some(1_000),
            order_by: Some("name asc".to_string()),
            ..Default::default()
        };
        let (documents, _) = DocumentEngine::new(self.pool.clone())
            .list(&ctx, &query)
            .await?;

        let scripts = documents
            .iter()
            .filter(|doc| truthy(doc.get("enabled")))
            .filter_map(server_script)
            .filter(|script| match self.engine.validate(&script.script) {
                Ok(()) => true,
                Err(error) => {
                    // A row saved before the authoring-time check (or edited
                    // directly in the database) must not take the hook down:
                    // skip it, keep the rest of the catalogue, and say why.
                    tracing::warn!(
                        script = %script.name,
                        %error,
                        "server script skipped: invalid Rhai source"
                    );
                    false
                }
            })
            .collect::<Vec<_>>();

        {
            let mut current = self.scripts.write().unwrap_or_else(PoisonError::into_inner);
            *current = Arc::new(scripts.clone());
        }
        self.declare_methods(&scripts);
        // New DocTypes may have appeared since boot; re-installing is
        // tag-idempotent and also refreshes the reload hook.
        super::install(self);
        Ok(())
    }

    /// Enabled event scripts for `doctype`/`event`, in document-name order.
    pub fn event_scripts(&self, doctype: &str, event: &str) -> Vec<ServerScript> {
        self.snapshot()
            .iter()
            .filter(|script| script.script_type == ScriptType::DocTypeEvent)
            .filter(|script| script.reference_doctype == doctype)
            .filter(|script| script.event_type == event)
            .cloned()
            .collect()
    }

    /// The engine every event/API script runs on.
    pub const fn engine(&self) -> &ScriptEngine {
        &self.engine
    }

    /// Enabled browser scripts for one `DocType`.
    ///
    /// # Errors
    ///
    /// `NotFound` when the `DocType` itself is not registered, or the document
    /// engine's read error.
    #[allow(clippy::result_large_err)] // same rationale as `reload`.
    pub(crate) async fn client_scripts(&self, doctype: &str) -> Result<Vec<ClientScript>> {
        if ferris_schema::get_doctype(doctype).is_none() {
            return Err(Error::Document(DocumentError::NotFound {
                doctype: "DocType".to_string(),
                name: doctype.to_string(),
            }));
        }
        let Some(meta) = ferris_api::store::effective_meta(&self.pool, CLIENT_SCRIPT).await? else {
            return Err(Error::Document(DocumentError::NotFound {
                doctype: "DocType".to_string(),
                name: CLIENT_SCRIPT.to_string(),
            }));
        };
        let mut ctx = system_ctx(CLIENT_SCRIPT);
        ctx.meta = Some(&meta);
        let query = ListQuery {
            filters: HashMap::from([("dt".to_string(), Value::from(doctype))]),
            limit: Some(500),
            order_by: Some("name asc".to_string()),
            ..Default::default()
        };
        let (documents, _) = DocumentEngine::new(self.pool.clone())
            .list(&ctx, &query)
            .await?;
        Ok(documents
            .iter()
            .filter(|doc| truthy(doc.get("enabled")))
            .filter_map(|doc| {
                let script = text(doc, "script");
                if script.trim().is_empty() {
                    return None;
                }
                Some(ClientScript {
                    name: text(doc, "name"),
                    script,
                })
            })
            .collect())
    }

    /// Seed a snapshot and declare its methods without a database round-trip.
    /// Only the handler/registry test needs this.
    #[cfg(test)]
    pub fn declare_for_tests(&self, scripts: &[ServerScript]) {
        {
            let mut current = self.scripts.write().unwrap_or_else(PoisonError::into_inner);
            *current = Arc::new(scripts.to_vec());
        }
        self.declare_methods(scripts);
    }

    fn snapshot(&self) -> Arc<Vec<ServerScript>> {
        Arc::clone(&self.scripts.read().unwrap_or_else(PoisonError::into_inner))
    }

    fn declare_methods(&self, scripts: &[ServerScript]) {
        for script in scripts.iter().filter(|script| script.is_api()) {
            let script_name = script.script_name.trim();
            if script_name.is_empty() {
                continue;
            }
            self.methods.declare(
                format!("script.{script_name}"),
                Arc::new(ScriptMethod::new(
                    &script.name,
                    script_name.to_string(),
                    self.engine.clone(),
                    Arc::clone(&self.scripts),
                )),
            );
        }
    }
}

/// Read context for a framework-owned, administrator-authored catalogue.
fn system_ctx(doctype: &str) -> EngineContext<'_> {
    let mut ctx = EngineContext::new(doctype, "");
    ctx.allow_anonymous = true;
    ctx.suppress_events = true;
    ctx
}

fn server_script(doc: &Value) -> Option<ServerScript> {
    let script = text(doc, "script");
    if script.trim().is_empty() {
        return None;
    }
    let script_type = match text(doc, "script_type").trim() {
        value if value.eq_ignore_ascii_case("API") => ScriptType::Api,
        _ => ScriptType::DocTypeEvent,
    };
    Some(ServerScript {
        name: text(doc, "name"),
        script_name: text(doc, "script_name").trim().to_string(),
        script_type,
        event_type: text(doc, "event_type").trim().to_string(),
        reference_doctype: text(doc, "reference_doctype").trim().to_string(),
        script,
    })
}

fn text(doc: &Value, field: &str) -> String {
    doc.get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// Check fields arrive as a bool, `0/1` or `"1"`/`"true"` depending on the
/// dialect and on how the row was written.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(number)) => number.as_i64().unwrap_or(0) != 0,
        Some(Value::Decimal(number)) => !number.is_zero(),
        Some(Value::String(text)) => matches!(
            text.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ),
        _ => false,
    }
}
