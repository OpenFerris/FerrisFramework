//! Schema registration and engine-hook wiring for a declared app.

use std::sync::Arc;

use anyhow::{Context, Result};
use tracing::{info, warn};

use ferris_document::engine::DocumentEngine;
use ferris_document::naming::NamingSeriesStore;
use ferris_schema::try_register_app_doctype;

use super::hooks::{EVENT_POINTS, register_event_hook};
use super::registry::PluginStore;
use super::virtual_provider::{WasmVirtualFieldProvider, WasmVirtualProvider};
use crate::Plugin;
use crate::descriptor;
use crate::ferris::framework::descriptor::Descriptor;

/// Validate one declared `DocType` and append it to the registration batch.
///
/// Shared by the descriptor subset and `schema.declare-doctype`, so an app
/// cannot bypass the canonical fieldtype or ownership checks by choosing the
/// other surface.
fn prepare_meta(
    module: &str,
    meta: ferris_schema::DoctypeMeta,
    prepared: &mut Vec<(ferris_schema::DoctypeMeta, String)>,
) -> Result<()> {
    ferris_schema::registry::validate_app_doctype(module, &meta)
        .with_context(|| format!("app {module} cannot register DocType {}", meta.name))?;
    // The meta is the fingerprint: a DocType edited in the app while the dev
    // server runs must re-register, otherwise the schema the engine uses stays
    // frozen at whatever the first reload declared.
    let fingerprint = serde_json::to_string(&meta)?;
    prepared.push((meta, fingerprint));
    Ok(())
}

/// Build (and validate) every `DoctypeMeta` one `describe()` pass declares.
///
/// Shared by the wiring pass and by trap recovery's provider rebind, so both
/// read the descriptor subset and the `schema.declare-doctype` escape hatch
/// through the same validation and the same ownership rules.
fn prepared_metas(
    module: &str,
    described: &Descriptor,
    declared: &[String],
) -> Result<Vec<(ferris_schema::DoctypeMeta, String)>> {
    let mut prepared = Vec::with_capacity(described.doctypes().len() + declared.len());
    for dt in described.doctypes() {
        prepare_meta(module, descriptor::doctype_meta(dt, module), &mut prepared)?;
    }
    // The escape hatch: `schema.declare-doctype` staged the full metadata
    // during `describe()`. Validate and register it through the same path as
    // a descriptor declaration, so the two cannot disagree about ownership,
    // reserved names or fieldtypes.
    for definition in declared {
        let meta: ferris_schema::DoctypeMeta = serde_json::from_str(definition)
            .with_context(|| format!("app {module} declared an invalid DocType JSON"))?;
        prepare_meta(module, meta, &mut prepared)?;
    }
    Ok(prepared)
}

/// The virtual-provider binding one declared `DocType` needs.
struct VirtualBinding {
    name: String,
    is_virtual: bool,
    fields: Vec<String>,
}

/// The provider bindings a prepared batch carries: a virtual `DocType` is
/// served by the app itself, and every field marked `virtual` gets its own
/// `(doctype, field)` provider.
fn virtual_bindings(prepared: &[(ferris_schema::DoctypeMeta, String)]) -> Vec<VirtualBinding> {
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
/// The registries are process-wide and outlive a reload or a trap recovery, so
/// every pass replaces the previous `Weak` binding. This is the only side
/// effect trap recovery needs from the wiring code: the schema is already
/// registered, and re-running `ensure_table` would be pure overhead.
fn bind_virtual_providers(module: &str, plugin: &Arc<Plugin>, bindings: &[VirtualBinding]) {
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
    }
}

impl PluginStore {
    /// Consume `describe()`: register the advertised `DocTypes` with the engine
    /// and the schema registry so the framework knows them. Also registers any
    /// `"themes"` the app declared (the extensible theme registry in
    /// `ferris-core`). Idempotent, so it is safe to call again after a hot
    /// reload. Returns the `DocTypes` that were wired on this call.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or wiring the declared schema
    /// fails.
    pub async fn register_doctypes(&self) -> Result<Vec<String>> {
        let plugins = self.plugins();
        if plugins.is_empty() {
            anyhow::bail!("no plugin loaded");
        }
        let mut wired = Vec::new();
        for plugin in plugins {
            // The cache: a plugin that already described itself (boot preload,
            // wiring, a recovered instance) is not re-entered here.
            let res = plugin.descriptor().await;
            let described = self
                .guard_trap(res, plugin.name())
                .await
                .map_err(anyhow::Error::from)?;
            let declared = plugin.take_declared_doctypes();
            wired.extend(
                self.register_doctypes_of(plugin.name(), &described, &declared, &plugin)
                    .await?,
            );
        }
        Ok(wired)
    }

    /// As [`Self::register_doctypes`], for a plugin that is not published yet.
    ///
    /// This is what makes a reload atomic: the new component's `DocTypes` reach
    /// the registry and the engine *before* it becomes the plugin requests are
    /// served from, so no request ever sees the two halves disagree.
    ///
    /// A declared `is_virtual` `DocType` also gets its provider: the app itself,
    /// bound through the reserved `virtual-call` route of `handle-request`. The
    /// binding is refreshed on every pass, even when the metadata fingerprint is
    /// unchanged, so a reload can never leave a provider pointing at the
    /// replaced instance.
    ///
    /// Every field the declared `DocType` marks `virtual` gets a
    /// `virtual-field` provider bound to `(doctype, field)` on this instance.
    /// Re-registering replaces the previous `Weak` binding, so a hot reload
    /// cannot retain a dead component or leave a field computing from the
    /// replaced one.
    ///
    /// # Errors
    ///
    /// Returns an error when the plugin's `describe()` call fails or a schema
    /// registration fails.
    #[allow(clippy::significant_drop_tightening)] // `synced` is the dedup guard for the whole loop: each iteration reads and writes it.
    #[allow(clippy::too_many_lines)] // one pass: metadata validation, themes, workspaces, UI, then the per-DocType registration
    pub async fn register_doctypes_of(
        &self,
        module: &str,
        described: &Descriptor,
        declared: &[String],
        plugin: &Arc<Plugin>,
    ) -> Result<Vec<String>> {
        let module = module.to_string();

        // Validate the **whole** descriptor before any side effect. Themes,
        // workspaces and UI extensions are registered below; if a later DocType
        // were refused, a reload would have left those changes applied without
        // the schema they belong to. Building and checking the metadata first
        // also lets the strict fieldtype allowlist fail with the exact field.
        let prepared = prepared_metas(&module, described, declared)?;
        let bindings = virtual_bindings(&prepared);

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
            &module,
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
            &module,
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

        let mut wired = Vec::new();
        let mut synced = self
            .synced
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if synced.is_empty() {
            // First registration: make sure naming series work on a fresh DB.
            crate::setup::block_on(NamingSeriesStore::ensure_table(&self.pool))?;
        }
        for (meta, fingerprint) in prepared {
            let name = meta.name.clone();
            let key = (module.clone(), name.clone());
            let is_virtual = meta.is_virtual;
            if synced.get(&key).is_none_or(|seen| *seen != fingerprint) {
                try_register_app_doctype(&module, meta)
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
        // A virtual DocType is backed by the app's `virtual-call` export, never
        // by `tab<DocType>`. Binding on every wiring pass (not only when the
        // schema fingerprint changed) is what rebinds a hot reload to the
        // instance now running.
        bind_virtual_providers(&module, plugin, &bindings);
        Ok(wired)
    }

    /// Re-bind the virtual `DocType`/field providers of a rebuilt instance
    /// without re-running the schema work.
    ///
    /// Trap recovery uses this: the component's `DocTypes` are already
    /// registered (their fingerprints are in `synced`) and their tables already
    /// exist, but the process-wide provider registry still points at the
    /// poisoned instance. Re-running [`Self::register_doctypes_of`] would
    /// repeat every `ensure_table`; this only replaces the `Weak` bindings.
    ///
    /// # Errors
    ///
    /// Returns an error when the rebuilt instance cannot describe itself or a
    /// declaration it staged is invalid.
    pub(super) async fn rebind_virtual_of(plugin: &Arc<Plugin>) -> Result<()> {
        let described = plugin.descriptor().await.map_err(anyhow::Error::from)?;
        let declared = plugin.take_declared_doctypes();
        let prepared = prepared_metas(plugin.name(), &described, &declared)?;
        bind_virtual_providers(plugin.name(), plugin, &virtual_bindings(&prepared));
        Ok(())
    }

    /// Wire the plugin's `DocTypes` into the engine lifecycle: every create /
    /// save / submit / cancel / trash of those `DocTypes` is forwarded to the
    /// plugin's `doctype_event` export. Idempotent across hot reloads.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or wiring fails.
    pub async fn wire_engine_events(self: &Arc<Self>) -> Result<()> {
        self.start_drainer();
        let plugin = self
            .loaded()
            .ok_or_else(|| anyhow::anyhow!("no plugin loaded"))?;
        self.wire_events_of(&plugin).await
    }

    /// Wire the lifecycle hooks of a plugin that is not published yet. The
    /// description is read from the instance's cache (describing it first if
    /// this is the first consumer) and is deliberately **not** trap-guarded:
    /// this plugin is not published, so a trap must fail the reload cleanly
    /// (the previous plugin stays serving) instead of
    /// [`PluginStore::recover_after_trap`] swapping in a half-wired component.
    pub(super) async fn wire_events_of(self: &Arc<Self>, plugin: &Arc<Plugin>) -> Result<()> {
        let described = plugin.descriptor().await?;
        let declared = plugin.take_declared_doctypes();
        for doctype in self
            .register_doctypes_of(plugin.name(), &described, &declared, plugin)
            .await?
        {
            for (point, event) in EVENT_POINTS {
                register_event_hook(self.clone(), &doctype, point, event);
            }
        }
        Ok(())
    }
}
