//! Native module composition.
//!
//! This is the only place that knows which verticals are compiled and enabled.
//! `ferris-api` owns the contract and the generic REST surface; a vertical owns
//! its routes and implements [`ferris_api::Module`]. The server builds the list
//! from the compile-time feature and the operator's `[features]` switch, then
//! hands it to the router builder.
//!
//! A vertical that is not compiled or is disabled by configuration is absent
//! from the registry, so its routes do not exist (404) and its `OpenAPI` paths are
//! not advertised. That is the honest projection: no handler pretends to work.

use std::sync::Arc;

use axum::Router;
use axum::extract::FromRef;
use ferris_api::{ApiState, Module, ModuleRegistry, ModuleState};
use ferris_auth::AuthState;
use ferris_core::FeatureFlags;

/// Build the ordered module registry for this process.
pub fn native_modules(features: &FeatureFlags) -> ModuleRegistry {
    // `features` is read only by the compiled-in verticals; keep the API-only
    // build warning-free without changing the public signature.
    let _ = features;
    let mut modules: Vec<Arc<dyn Module>> = Vec::new();

    #[cfg(feature = "files")]
    if features.files {
        let files = ferris_files::FilesModule::default();
        // `/private/files/<path>` must share the exact store/ACL the Desk API
        // uses, so it is a second view over the same `SignedDownloads` cell
        // rather than a second store. It boots nothing: `files` above fills the
        // cell first (same order, stable sort).
        let private = files.private_mount();
        modules.push(Arc::new(files));
        modules.push(Arc::new(private));
    }

    #[cfg(feature = "print")]
    if features.print {
        modules.push(Arc::new(ferris_print::PrintModule::default()));
    }

    #[cfg(feature = "report")]
    if features.report {
        modules.push(Arc::new(ferris_report::ReportModule::new()));
    }

    #[cfg(feature = "email")]
    if features.email {
        modules.push(Arc::new(ferris_email::EmailModule));
    }

    #[cfg(feature = "integrations")]
    modules.push(Arc::new(ferris_integrations::IntegrationsModule));

    // The state-driven mirrors are the host's own module: it spawns from the
    // sources the composition root installed before boot and owns the task.
    modules.push(Arc::new(crate::observability::ObservabilityModule));

    // The CMS/public-site declarations live with `ferris-website`; the pages
    // themselves are the host's catch-all (they also serve the Desk shell).
    #[cfg(feature = "cms")]
    modules.push(Arc::new(ferris_website::WebsiteModule));

    // Socket.io is a middleware layer on the shared listener, not an `/api`
    // route table; the module records the feature in the registry.
    #[cfg(feature = "realtime")]
    if features.realtime {
        modules.push(Arc::new(ferris_realtime::RealtimeModule));
    }

    // Background services: the host still starts the workers with its composed
    // settings, but the features are part of the same registry.
    #[cfg(feature = "jobs")]
    if features.jobs {
        modules.push(Arc::new(ferris_jobs::JobsModule));
    }
    #[cfg(feature = "scheduler")]
    if features.scheduler {
        modules.push(Arc::new(ferris_scheduler::SchedulerModule));
    }

    // Rhai is pure computation and always compiled; the host owns the
    // catalogue, the hooks and the `script.<name>` methods.
    modules.push(Arc::new(ferris_script::ScriptModule));

    // Framework base methods (`search.query`, `workspace.*`, `data.*`,
    // `tour.list`, `collab.*`, and `email.send` when compiled). They are not a
    // vertical: they publish the capabilities the WIT `data` contract reaches
    // through `call-method`, so they are registered in every build.
    modules.push(Arc::new(
        super::base_methods::FrameworkMethodsModule::default(),
    ));

    // Backup artifacts are a host operation, not a vertical: the CLI writes
    // them and this mount only exposes them to administrators. It stays
    // registered in every build so a deployment without the `files` feature
    // still has a way to retrieve its database snapshot.
    modules.push(Arc::new(super::backups::BackupsModule::from_env()));

    ModuleRegistry::new(modules)
}

/// Mount every module's public router, outside the authenticated API.
///
/// A module opts in by returning a real prefix from `public_mount()`; the
/// default `/` is reserved so a module cannot accidentally register a
/// catch-all in front of the whole server. Routers that share a prefix merge
/// first, because axum allows one wildcard service per prefix.
pub(super) fn mount_public<S>(
    mut router: Router<S>,
    modules: &ModuleRegistry,
    state: &S,
) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    Arc<ApiState>: FromRef<S>,
    AuthState: FromRef<S>,
{
    let module_state = ModuleState::from_state(state);
    let mut mounts: Vec<(&'static str, Router<ModuleState>)> = Vec::new();
    for module in modules.modules() {
        let prefix = module.public_mount();
        if prefix == "/" {
            continue;
        }
        let public_routes = module.public_routes();
        if let Some((_, mounted)) = mounts.iter_mut().find(|(p, _)| *p == prefix) {
            let existing = std::mem::replace(mounted, Router::new());
            *mounted = existing.merge(public_routes);
        } else {
            mounts.push((prefix, public_routes));
        }
    }
    for (prefix, public_routes) in mounts {
        router = router.nest_service(prefix, public_routes.with_state(module_state.clone()));
    }
    router
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    fn names(features: &FeatureFlags) -> Vec<&'static str> {
        native_modules(features)
            .modules()
            .iter()
            .map(|module| module.name())
            .collect()
    }

    /// The registry is the projection of the runtime switches: a compiled
    /// vertical appears only when the operator enables it. Features without a
    /// runtime flag (integrations, website, script) follow the compile-time
    /// gate alone, so they stay.
    #[test]
    fn registry_follows_the_feature_switches() {
        let mut features = FeatureFlags::default();
        let enabled = names(&features);
        for expected in [
            "files",
            "print",
            "report",
            "email",
            "integrations",
            "website",
            "realtime",
            "jobs",
            "scheduler",
            "script",
        ] {
            #[cfg(feature = "files")]
            if expected == "files" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "print")]
            if expected == "print" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "report")]
            if expected == "report" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "email")]
            if expected == "email" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "integrations")]
            if expected == "integrations" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "cms")]
            if expected == "website" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "realtime")]
            if expected == "realtime" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "jobs")]
            if expected == "jobs" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            #[cfg(feature = "scheduler")]
            if expected == "scheduler" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
            if expected == "script" {
                assert!(enabled.contains(&expected), "{enabled:?}");
            }
        }

        features.files = false;
        features.print = false;
        features.report = false;
        features.email = false;
        features.realtime = false;
        features.jobs = false;
        features.scheduler = false;
        let remaining = names(&features);
        for disabled in [
            "files",
            "print",
            "report",
            "email",
            "realtime",
            "jobs",
            "scheduler",
        ] {
            assert!(
                !remaining.contains(&disabled),
                "a disabled vertical must not be registered: {remaining:?}"
            );
        }
        #[cfg(feature = "integrations")]
        assert!(
            remaining.contains(&"integrations"),
            "integrations has no runtime switch: {remaining:?}"
        );
    }

    /// A feature that was compiled out has no module, so its routes cannot be
    /// mounted. The `cfg` is evaluated per build, which is what makes the
    /// matrix test (`--no-default-features --features api`) meaningful.
    #[test]
    fn a_compiled_out_feature_is_not_in_the_registry() {
        let enabled = names(&FeatureFlags::default());
        // Always-on modules (script, framework methods, backups) keep the
        // binding used when every optional feature is compiled in.
        assert!(
            !enabled.is_empty(),
            "the base modules are registered: {enabled:?}"
        );
        #[cfg(not(feature = "files"))]
        assert!(!enabled.contains(&"files"), "{enabled:?}");
        #[cfg(not(feature = "print"))]
        assert!(!enabled.contains(&"print"), "{enabled:?}");
        #[cfg(not(feature = "report"))]
        assert!(!enabled.contains(&"report"), "{enabled:?}");
        #[cfg(not(feature = "email"))]
        assert!(!enabled.contains(&"email"), "{enabled:?}");
        #[cfg(not(feature = "integrations"))]
        assert!(!enabled.contains(&"integrations"), "{enabled:?}");
        #[cfg(not(feature = "cms"))]
        assert!(!enabled.contains(&"website"), "{enabled:?}");
        #[cfg(not(feature = "realtime"))]
        assert!(!enabled.contains(&"realtime"), "{enabled:?}");
        #[cfg(not(feature = "jobs"))]
        assert!(!enabled.contains(&"jobs"), "{enabled:?}");
        #[cfg(not(feature = "scheduler"))]
        assert!(!enabled.contains(&"scheduler"), "{enabled:?}");
    }

    /// One module per feature: a duplicate name would mean the registry lists
    /// the same vertical twice.
    #[test]
    fn every_module_has_a_unique_name() {
        let enabled = names(&FeatureFlags::default());
        let unique: HashSet<_> = enabled.iter().copied().collect();
        assert_eq!(unique.len(), enabled.len(), "{enabled:?}");
    }

    /// A path documented twice would mean two modules mount the same route;
    /// axum rejects the merge, but the test names the conflicting path first.
    #[test]
    fn no_two_modules_document_the_same_path() {
        let features = FeatureFlags::default();
        let mut seen = HashSet::new();
        for module in native_modules(&features).modules() {
            for (path, _) in module.openapi().paths {
                assert!(
                    seen.insert(path.clone()),
                    "module `{}` documents `{path}` twice",
                    module.name()
                );
            }
        }
    }

    /// Every documented path belongs to the module's own mount, so the router
    /// and the `OpenAPI` document cannot drift apart.
    #[test]
    fn every_openapi_path_is_under_its_module_mount() {
        let features = FeatureFlags::default();
        for module in native_modules(&features).modules() {
            let mount = module.mount();
            let public = module.public_mount();
            for (path, operation) in module.openapi().paths {
                let owned = path.starts_with(mount) || (public != "/" && path.starts_with(public));
                assert!(
                    owned,
                    "module `{}` documents `{path}` outside `{mount}`/`{public}`",
                    module.name()
                );
                assert!(
                    operation.is_object(),
                    "module `{}` documents `{path}` without an operation object",
                    module.name()
                );
            }
        }
    }

    /// One assertion per routed module: its fragment is present. Metadata-only
    /// modules are allowed to document nothing.
    #[test]
    fn every_routed_module_documents_its_paths() {
        let features = FeatureFlags::default();
        for module in native_modules(&features).modules() {
            let routed = matches!(module.name(), "print" | "report" | "email" | "backups");
            let paths = module.openapi().paths;
            if routed {
                assert!(
                    !paths.is_empty(),
                    "module `{}` mounts routes without documenting them",
                    module.name()
                );
            }
        }
    }
}
