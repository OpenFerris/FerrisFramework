//! DocType registration, engine-hook wiring and descriptor registries.
//!
//! Durable metadata is **not** part of `describe()` anymore. The app's
//! DocTypes live as one JSON document per file under
//! `plugins/<app>/doctypes/*.json`; the CLI reads and validates that bundle and
//! hands every definition to [`PluginStore::register_app_doctypes`]. That seam
//! is the only way an app's schema reaches the engine. `describe()` still
//! contributes the runtime registries (themes, workspaces, UI extensions),
//! which [`PluginStore::wire_events_of`] applies at load.

use std::collections::BTreeSet;
use std::sync::Arc;

use anyhow::{Context, Result};
use tracing::{info, warn};

use ferris_document::engine::DocumentEngine;
use ferris_document::naming::NamingSeriesStore;
use ferris_schema::{DoctypeMeta, try_register_app_doctype};

use super::hooks::{EVENT_POINTS, register_event_hook};
use super::registry::PluginStore;
use super::virtual_provider::{
    WasmVirtualFieldBatchProvider, WasmVirtualFieldProvider, WasmVirtualProvider,
};
use crate::PluginPool;
use crate::descriptor;
use crate::ferris::framework::descriptor::Descriptor;

/// Validate one DocType and append it to the registration batch.
///
/// The metadata is the app's own declaration read from its world; the host
/// checks the canonical fieldtype list, reserved names and cross-app
/// ownership before any side effect.
fn prepare_meta(
    module: &str,
    meta: DoctypeMeta,
    prepared: &mut Vec<(DoctypeMeta, String)>,
) -> Result<()> {
    ferris_schema::registry::validate_app_doctype(module, &meta)
        .with_context(|| format!("app {module} cannot register DocType {}", meta.name))?;
    // The meta is the fingerprint: a DocType edited while the dev server runs
    // must re-register, otherwise the schema the engine uses stays frozen at
    // whatever the first reload registered.
    let fingerprint = serde_json::to_string(&meta)?;
    prepared.push((meta, fingerprint));
    Ok(())
}

/// The virtual-provider binding one registered `DocType` needs.
struct VirtualBinding {
    name: String,
    is_virtual: bool,
    fields: Vec<String>,
}

/// The provider bindings a prepared batch carries: a virtual `DocType` is
/// served by the app itself, and every field marked `virtual` gets its own
/// `(doctype, field)` provider.
fn virtual_bindings(prepared: &[(DoctypeMeta, String)]) -> Vec<VirtualBinding> {
    prepared
        .iter()
        .map(|(meta, _)| VirtualBinding {
            name: meta.name.clone(),
            is_virtual: meta.is_virtual,
            fields: meta
                .fields
                .iter()
                .filter(|field| field.r#virtual)
                .map(|field| field.fieldname.clone())
                .collect(),
        })
        .collect()
}

/// Bind (or replace) the virtual `DocType`/field providers of one app.
///
/// The registries are process-wide and outlive a reload, so every pass replaces
/// the previous `Weak` binding. Trap recovery does **not** need this pass: the
/// provider is bound to the app's pool, and recovery replaces one instance
/// inside that pool, so the existing `Weak` stays valid. Re-running
/// `ensure_table` would be pure overhead.
fn bind_virtual_providers(module: &str, plugin: &Arc<PluginPool>, bindings: &[VirtualBinding]) {
    for binding in bindings {
        // A virtual DocType is backed by the app's `virtual-call` export,
        // never by `tab<DocType>`.
        if binding.is_virtual {
            ferris_document::register_virtual_doctype(
                &binding.name,
                Arc::new(WasmVirtualProvider::new(plugin, &binding.name)),
            );
            info!(
                doctype = %binding.name,
                module = %module,
                app = %plugin.name(),
                "app virtual DocType provider registered"
            );
        }
        for field in &binding.fields {
            ferris_document::register_virtual_field_with_context(
                &binding.name,
                field,
                Arc::new(WasmVirtualFieldProvider::new(plugin, &binding.name, field)),
            );
            info!(
                doctype = %binding.name,
                field = %field,
                module = %module,
                app = %plugin.name(),
                "app virtual field provider registered"
            );
        }
        if !binding.fields.is_empty() {
            ferris_document::register_virtual_field_batch(
                &binding.name,
                Arc::new(WasmVirtualFieldBatchProvider::new(
                    plugin,
                    &binding.name,
                    binding.fields.clone(),
                )),
            );
            info!(
                doctype = %binding.name,
                fields = binding.fields.len(),
                module = %module,
                app = %plugin.name(),
                "app virtual field batch provider registered"
            );
        }
    }
}

impl PluginStore {
    /// Register the DocTypes an app's files declare.
    ///
    /// `definitions` is one full `ferris_schema::DoctypeMeta` JSON document per
    /// DocType — exactly what each `plugins/<app>/doctypes/*.json` file
    /// contains. The bundle is validated as a whole before any side effect, so
    /// a bad definition never leaves a half-registered schema. Registration is
    /// keyed by `(app, doctype)`: the same definition applied twice is a no-op,
    /// while an edited one re-registers, because the JSON is the fingerprint.
    ///
    /// The app does not have to be published yet (a migration registers before
    /// serving); when its component is loaded, a virtual `DocType`/field is
    /// bound to that instance as part of the same call.
    ///
    /// # Errors
    ///
    /// Returns an error when a definition is not valid JSON, repeats another
    /// definition in the same bundle, is refused by the schema registry, or the
    /// engine cannot create its table. Nothing is registered on any error.
    pub fn register_app_doctypes(
        &self,
        app: &str,
        definitions: Vec<String>,
    ) -> Result<Vec<String>> {
        let module = app.to_string();
        let mut prepared = Vec::with_capacity(definitions.len());
        let mut seen = BTreeSet::new();
        for definition in definitions {
            let meta: DoctypeMeta = serde_json::from_str(&definition)
                .with_context(|| format!("app {module} declared an invalid DocType JSON"))?;
            if !seen.insert(meta.name.clone()) {
                anyhow::bail!(
                    "app {module} declares DocType {} more than once in the same bundle",
                    meta.name
                );
            }
            prepare_meta(&module, meta, &mut prepared)?;
        }
        let plugin = self.get(app);
        let wired = self.apply_prepared_doctypes(&module, prepared, plugin.as_ref())?;
        // The caller finished registering this app: a drainer that a load path
        // started right after the swap may now query the database.
        self.mark_registration_complete();
        Ok(wired)
    }

    /// Register a validated batch and return the DocTypes whose fingerprint
    /// changed on this pass.
    #[allow(clippy::significant_drop_tightening)] // `synced` is the dedup guard for the whole loop.
    fn apply_prepared_doctypes(
        &self,
        module: &str,
        prepared: Vec<(DoctypeMeta, String)>,
        plugin: Option<&Arc<PluginPool>>,
    ) -> Result<Vec<String>> {
        let bindings = virtual_bindings(&prepared);
        let mut wired = Vec::new();
        let mut synced = self
            .synced
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !self.naming_ready.load(std::sync::atomic::Ordering::Acquire) {
            // Construction could not prepare it (or this store was built over a
            // database that was not ready yet). Retry once here, still before
            // any registration side effect, and keep the failure loud: the
            // first registration fails closed instead of registering against a
            // missing `tab_series`.
            crate::setup::block_on(NamingSeriesStore::ensure_table(&self.pool))?;
            self.naming_ready
                .store(true, std::sync::atomic::Ordering::Release);
        }
        for (meta, fingerprint) in prepared {
            let name = meta.name.clone();
            let key = (module.to_string(), name.clone());
            let is_virtual = meta.is_virtual;
            if synced.get(&key).is_none_or(|seen| *seen != fingerprint) {
                try_register_app_doctype(module, meta)
                    .with_context(|| format!("app {module} cannot register DocType {name}"))?;
                // A virtual DocType owns no storage: its provider answers every
                // operation, so there is no `tab…` table to materialise.
                if !is_virtual {
                    let engine = DocumentEngine::new(self.pool.clone());
                    crate::setup::block_on(engine.ensure_table(&name))?;
                }
                synced.insert(key, fingerprint);
                info!(doctype = %name, module = %module, "app DocType registered");
                wired.push(name);
            }
        }
        drop(synced);
        // A virtual DocType is backed by the app's `virtual-call` export, never
        // by `tab<DocType>`. Binding on every registration pass (not only when
        // the schema fingerprint changed) is what rebinds a hot reload to the
        // instance now running.
        if let Some(plugin) = plugin {
            bind_virtual_providers(module, plugin, &bindings);
        }
        Ok(wired)
    }

    /// Wire the lifecycle hooks of every DocType already registered for `app`.
    ///
    /// The hook set is a property of the app, not of one instance, so a reload
    /// re-runs this against the same `(app, doctype)` records. Metadata
    /// registration is [`Self::register_app_doctypes`]; the files pipeline calls
    /// this after it has registered the bundle (hooks themselves will come from
    /// `plugins/<app>/hooks.json` in that phase).
    pub fn wire_app_doctypes(self: &Arc<Self>, app: &str) {
        if self.is_process_only(app) {
            // The process worker owns its lifecycle hooks; the host store only
            // keeps the metadata/UI projection.
            return;
        }
        let names: Vec<String> = self
            .synced
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .keys()
            .filter(|(owner, _)| owner == app)
            .map(|(_, doctype)| doctype.clone())
            .collect();
        for doctype in names {
            for (point, event) in EVENT_POINTS {
                register_event_hook(self.clone(), &doctype, point, event);
            }
        }
    }

    /// Apply the runtime registries an app declares in `describe()` (themes,
    /// workspaces, folders and the UI extension catalogue).
    fn apply_descriptor_of(&self, module: &str, described: &Descriptor) -> Result<()> {
        let theme_registration = ferris_core::themes::register_themes(
            described
                .themes()
                .into_iter()
                .map(ferris_core::themes::ThemeSpec::from)
                .collect(),
        );
        for warning in &theme_registration.warnings {
            warn!("themes ({module}): {warning}");
        }

        let workspace_registration = ferris_core::workspaces::register_app_workspaces(
            module,
            described
                .folders()
                .into_iter()
                .map(ferris_core::workspaces::WorkspaceFolderSpec::from)
                .collect(),
            described
                .workspaces()
                .into_iter()
                .map(descriptor::workspace_spec)
                .collect(),
        );
        for warning in &workspace_registration.warnings {
            warn!("workspaces ({module}): {warning}");
        }

        let mounted_extensions = described
            .form_views()
            .into_iter()
            .map(descriptor::form_view_spec)
            .collect();

        let ui_registration = ferris_core::ui_extensions::register_app_ui(
            module,
            ferris_core::ui_extensions::AppUiSpec {
                extensions: mounted_extensions,
                dashboards: described
                    .dashboards()
                    .into_iter()
                    .map(descriptor::dashboard_spec)
                    .collect(),
                widgets: described
                    .widgets()
                    .into_iter()
                    .map(descriptor::widget_def_spec)
                    .collect(),
                website: {
                    let website = described.website();
                    if website.is_empty() {
                        None
                    } else {
                        Some(descriptor::website_spec(&website))
                    }
                },
                assets: described.assets().into_iter().map(str::to_string).collect(),
            },
        );
        for warning in &ui_registration.warnings {
            warn!("ui extensions ({module}): {warning}");
        }
        Ok(())
    }

    /// Wire the plugin's registered `DocTypes` into the engine lifecycle: every
    /// create / save / submit / cancel / trash of those `DocTypes` is forwarded
    /// to the plugin's `doctype_event` export. Idempotent across hot reloads.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or wiring fails.
    pub async fn wire_engine_events(self: &Arc<Self>) -> Result<()> {
        self.start_drainer();
        // The caller wired the registered DocTypes itself: nothing else is
        // coming, so the drainer must not wait for a load-path registration.
        self.mark_registration_complete();
        let plugin = self
            .loaded()
            .ok_or_else(|| anyhow::anyhow!("no plugin loaded"))?;
        self.wire_events_of(&plugin).await
    }

    /// Wire the descriptor registries and the DocTypes of a plugin that is not
    /// published yet. The description is read from the instance's cache
    /// (describing it first if this is the first consumer) and is deliberately
    /// **not** trap-guarded: this plugin is not published, so a trap must fail
    /// the reload cleanly (the previous plugin stays serving) instead of
    /// [`PluginStore::recover_after_trap`] swapping in a half-wired component.
    pub(super) async fn wire_events_of(self: &Arc<Self>, plugin: &Arc<PluginPool>) -> Result<()> {
        let described = plugin.descriptor().await?;
        self.apply_descriptor_of(plugin.name(), &described)?;
        self.wire_app_doctypes(plugin.name());
        Ok(())
    }
}
