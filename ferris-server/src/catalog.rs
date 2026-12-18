//! The host's DocType catalog.
//!
//! Every crate declares its own DocTypes (in its own `doctypes` module); the
//! host only lists the crates, in a deterministic order, and calls them. Nothing
//! about a DocType is centralized here — this is wiring, not definition
//!.
//!
//! [`register_doctype_catalog`] must run **before** any workspace registration,
//! because a workspace validates its items against DocTypes that already exist.
//!
//! # Compile-time features
//!
//! A vertical that was not compiled has no crate to call, so its DocTypes and
//! workspaces are absent from the catalog. That is the honest projection: the
//! Desk would otherwise show a workspace whose every link 404s. The always-on
//! owners (`schema`, `api`, `document`, `auth`, the server itself) are called
//! unconditionally because `api` is the base every build carries.
#![allow(clippy::doc_markdown)]

/// The registry's seed instance type, spelled short for the helpers below.
type BuiltinWidget = ferris_core::ui_extensions::WidgetInstanceSpec;

/// Register every native crate's DocTypes, in order.
///
/// Idempotent: each crate overwrites its own keys, so calling this on every boot
/// (and after a hot reload) is safe.
pub fn register_doctype_catalog(modules: &ferris_api::ModuleRegistry) {
    // The schema crate owns the registry and (later) the framework metadata
    // DocTypes.
    ferris_schema::doctypes::register_doctypes();
    // The Desk shell's framework and Data DocTypes (Notification, Event,
    // Notification Settings, Desk Layout, Data Import/Export, naming, reports)
    // — ex `register_doctypes`.
    ferris_api::doctypes::register_doctypes();
    // The schema-of-schema DocTypes (`DocType`, `DocField`), owned by the
    // document engine crate.
    ferris_document::doctypes::register_doctypes();
    // The identity and access-control surface (Users).
    ferris_auth::doctypes::register_doctypes();
    // The unified server's System DocTypes.
    crate::doctypes::register_doctypes();
    // Optional verticals own their declarations: the registry is the only list
    // of features, so a module that is not registered contributes nothing.
    for module in modules.modules() {
        module.register_doctypes();
    }
}

/// Register the DocTypes of every compiled module, independent of the runtime
/// switches.
///
/// Used by `ferris doctor` to inspect the schema of a binary without booting a
/// server; an install may have `[features] print = false`, but the binary still
/// carries the declarations and the doctor should report them.
pub fn register_compiled_doctype_catalog() {
    let modules = crate::router::modules::native_modules(&ferris_core::FeatureFlags::default());
    register_doctype_catalog(&modules);
}

/// Register every native crate's Desk workspaces, in order, and log the result.
///
/// The host does not enumerate items — each crate declares its own workspace in
/// its own `workspaces` module and this only calls them, exactly like
/// [`register_doctype_catalog`]. Must run **after**
/// the DocType catalog so the start-up diagnostics can resolve every declared
/// doctype link against the full registry; the `ferris-api` filter that keeps
/// dead links out of the sidebar is `ferris_api::desk`.
///
/// Idempotent per owner: each crate replaces its own previous layout, so calling
/// this on every boot (and after a hot reload) is safe.
pub fn register_workspace_catalog(modules: &ferris_api::ModuleRegistry) {
    // Built as a list instead of two parallel arrays so a compiled-out vertical
    // removes its owner and its registration in one place: the zip can never
    // pair the wrong owner with the wrong set.
    let mut registered = Vec::new();
    registered.push((
        "ferris-schema",
        ferris_schema::workspaces::register_workspaces(),
    ));
    registered.push((
        "ferris-auth",
        ferris_auth::workspaces::register_workspaces(),
    ));
    registered.push(("ferris-api", ferris_api::workspaces::register_workspaces()));
    registered.push(("ferris-server", crate::workspaces::register_workspaces()));

    for (owner, registration) in registered {
        for warning in &registration.warnings {
            tracing::warn!("workspace declaration ({owner}): {warning}");
        }
        tracing::info!("workspaces registered by {owner}: {:?}", registration.names);
    }
    // Optional verticals register their own workspaces; the module name is the
    // owner in the warning, so a bad declaration still names the crate that
    // produced it.
    for module in modules.modules() {
        let registration = module.register_workspaces();
        for warning in &registration.warnings {
            tracing::warn!("workspace declaration ({}): {warning}", module.name());
        }
        if !registration.names.is_empty() {
            tracing::info!(
                "workspaces registered by {}: {:?}",
                module.name(),
                registration.names
            );
        }
    }
    // The sidebar hides a declared link whose DocType is not registered; name
    // those once here instead of leaving them as a silent omission.
    for warning in ferris_api::desk::workspace_warnings() {
        tracing::warn!("{warning}");
    }
}

/// Register one host dashboard per declared workspace that does not carry an
/// explicit `dashboard` id.
///
/// The builtin dashboard is a convenience surface: it mirrors the workspace's
/// first DocType links as `host.stat` cards (up to three) plus a `host.table`
/// for the first one. Workspaces that declare their own `dashboard` keep it
/// untouched. Owner is `host-boards` so the host's widget catalog (`host`) is
/// not replaced.
pub fn register_builtin_dashboards() -> ferris_core::ui_extensions::Registration {
    use ferris_core::ui_extensions::{AppUiSpec, DashboardSpec, DashboardStyle, register_app_ui};
    use ferris_core::workspaces::registered_workspaces;

    // Existing ids/routes across every owner, so a builtin never shadows a
    // dashboard an app (or a previous boot) already registered.
    let mut taken_ids: Vec<String> = ferris_core::ui_extensions::registered_dashboards()
        .iter()
        .map(|d| d.id.clone())
        .collect();
    let mut taken_routes: Vec<String> = ferris_core::ui_extensions::registered_dashboards()
        .iter()
        .map(|d| d.route.clone())
        .collect();

    let mut dashboards: Vec<DashboardSpec> = Vec::new();

    for ws in registered_workspaces() {
        // Workspaces that declare their own dashboard keep it untouched.
        if ws
            .dashboard
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some()
        {
            continue;
        }

        // Collect (doctype, title) pairs, including groups, de-duplicated.
        let mut links: Vec<(String, String)> = Vec::new();
        collect_doctype_links(&ws.items, &mut links);

        // Collision handling: skip if id or route already taken.
        let route = format!("/board/{}", ws.name);
        if taken_ids.contains(&ws.name) || taken_routes.contains(&route) {
            continue;
        }
        // Also reject reserved/invalid routes defensively.
        if ferris_core::ui_extensions::dashboard_route_problem(&route).is_some() {
            continue;
        }

        let label = if ws.label.trim().is_empty() {
            ws.name.clone()
        } else {
            ws.label.clone()
        };

        let widgets = builtin_widgets(&ws.name, &links);

        dashboards.push(DashboardSpec {
            id: ws.name.clone(),
            label,
            route: route.clone(),
            default: false,
            // The board is the page: no extra surface behind the widgets.
            style: Some(DashboardStyle {
                background: Some("transparent".into()),
                ..DashboardStyle::default()
            }),
            widgets,
            mobile_widgets: Vec::new(),
        });
        taken_ids.push(ws.name.clone());
        taken_routes.push(route);
    }

    register_app_ui(
        "host-boards",
        AppUiSpec {
            dashboards,
            ..AppUiSpec::default()
        },
    )
}

/// The builtin widgets of one workspace, chosen from its DocType links.
///
/// The templates differ with the workspace's content so the generated boards
/// are not carbon copies: one link gets a full-width KPI and a wide action,
/// two links get the split layout (stats + actions + trend/table), and three
/// or more get the rich layout, alternating a side-by-side trend/table with a
/// full-width table. Every footprint is expressed directly in the desktop
/// 64 × 36 stage cells; the mobile view is derived proportionally when no
/// explicit mobile list is declared.
fn builtin_widgets(workspace: &str, links: &[(String, String)]) -> Vec<BuiltinWidget> {
    let mut widgets = vec![links_widget(workspace)];
    match links.len() {
        0 => {}
        1 => {
            let (doctype, title) = &links[0];
            widgets.push(stat_widget(doctype, title, 64));
            widgets.push(action_widget(workspace, doctype, title, false, 64));
            widgets.push(table_widget(doctype, title, 64));
        }
        2 => {
            for (doctype, title) in links {
                widgets.push(stat_widget(doctype, title, 32));
            }
            for (doctype, title) in links {
                widgets.push(action_widget(workspace, doctype, title, false, 32));
            }
            widgets.push(trend_widget(&links[0].0, &links[0].1, 32));
            widgets.push(table_widget(&links[1].0, &links[1].1, 32));
        }
        _ => {
            for (doctype, title) in links.iter().take(3) {
                widgets.push(stat_widget(doctype, title, 21));
            }
            let (doctype, title) = &links[0];
            widgets.push(action_widget(workspace, doctype, title, false, 32));
            widgets.push(action_widget(workspace, doctype, title, true, 32));
            if stable_parity(workspace) {
                widgets.push(trend_widget(doctype, title, 32));
                widgets.push(table_widget(doctype, title, 32));
            } else {
                widgets.push(table_widget(doctype, title, 64));
            }
        }
    }
    widgets
}

/// A stable, content-independent tie-breaker so two workspaces with the same
/// number of links do not necessarily get the same board.
fn stable_parity(value: &str) -> bool {
    value.bytes().map(u32::from).sum::<u32>() % 2 == 0
}

fn links_widget(workspace: &str) -> BuiltinWidget {
    BuiltinWidget {
        id: "links".to_string(),
        widget: "host.links".to_string(),
        label: Some("Links".to_string()),
        params: vec![
            ("workspace".to_string(), workspace.to_string()),
            ("title".to_string(), "Links".to_string()),
        ],
        span: Some(64),
        rows: Some(6),
        ..BuiltinWidget::default()
    }
}

fn stat_widget(doctype: &str, title: &str, span: u8) -> BuiltinWidget {
    BuiltinWidget {
        id: format!("{doctype}-stat"),
        widget: "host.stat".to_string(),
        label: Some(title.to_string()),
        params: vec![
            ("doctype".to_string(), doctype.to_string()),
            ("title".to_string(), title.to_string()),
        ],
        span: Some(span),
        ..BuiltinWidget::default()
    }
}

fn table_widget(doctype: &str, title: &str, span: u8) -> BuiltinWidget {
    BuiltinWidget {
        id: format!("{doctype}-table"),
        widget: "host.table".to_string(),
        label: Some(title.to_string()),
        params: vec![
            ("doctype".to_string(), doctype.to_string()),
            ("title".to_string(), title.to_string()),
            ("limit".to_string(), "10".to_string()),
            ("order".to_string(), "desc".to_string()),
        ],
        span: Some(span),
        rows: Some(6),
        ..BuiltinWidget::default()
    }
}

fn trend_widget(doctype: &str, title: &str, span: u8) -> BuiltinWidget {
    BuiltinWidget {
        id: format!("{doctype}-trend"),
        widget: "host.trend".to_string(),
        label: Some(title.to_string()),
        params: vec![
            ("doctype".to_string(), doctype.to_string()),
            ("title".to_string(), title.to_string()),
            ("days".to_string(), "30".to_string()),
        ],
        span: Some(span),
        rows: Some(6),
        ..BuiltinWidget::default()
    }
}

fn action_widget(
    workspace: &str,
    doctype: &str,
    title: &str,
    open: bool,
    span: u8,
) -> BuiltinWidget {
    let label_key = if open {
        "views.widget.action.open"
    } else {
        "views.widget.action.new"
    };
    let route = if open {
        format!("/desk/workspace/{workspace}/{doctype}")
    } else {
        format!("/desk/workspace/{workspace}/{doctype}/new")
    };
    let icon = if open { "list" } else { "plus" };
    let variant = if open { "outline" } else { "default" };
    BuiltinWidget {
        id: format!("{doctype}-{}", if open { "open" } else { "new" }),
        widget: "host.action".to_string(),
        label: Some(title.to_string()),
        params: vec![
            ("label".to_string(), label_key.to_string()),
            ("title".to_string(), title.to_string()),
            ("action".to_string(), "navigate".to_string()),
            ("route".to_string(), route),
            ("icon".to_string(), icon.to_string()),
            ("variant".to_string(), variant.to_string()),
        ],
        span: Some(span),
        rows: Some(3),
        ..BuiltinWidget::default()
    }
}

fn collect_doctype_links(
    items: &[ferris_core::workspaces::WorkspaceItemSpec],
    out: &mut Vec<(String, String)>,
) {
    for item in items {
        if let Some(doctype) = item.doctype.as_deref() {
            if !out.iter().any(|(d, _)| d == doctype) {
                let title = if item.label.trim().is_empty() {
                    doctype.to_string()
                } else {
                    item.label.clone()
                };
                out.push((doctype.to_string(), title));
            }
        }
        collect_doctype_links(&item.children, out);
    }
}

#[cfg(test)]
mod tests {
    /// The catalogue the host wires at boot, as `build_router` calls it.
    fn register_both_catalogs() {
        let modules = crate::router::modules::native_modules(&ferris_core::FeatureFlags::default());
        super::register_doctype_catalog(&modules);
        super::register_workspace_catalog(&modules);
    }

    /// The workspaces this build declares, sorted: the base owners plus one per
    /// compiled vertical. Written as a build-up so the test states the rule
    /// ("a workspace exists exactly when its crate was compiled") instead of a
    /// frozen list that would need editing on every feature change.
    fn expected_workspaces() -> Vec<&'static str> {
        let mut names = vec!["build", "data", "desk", "file", "geo", "system", "users"];
        #[cfg(feature = "email")]
        names.push("email");
        #[cfg(feature = "cms")]
        names.push("website");
        #[cfg(feature = "print")]
        names.push("printing");
        #[cfg(feature = "integrations")]
        names.push("integrations");
        names.sort_unstable();
        names
    }

    /// Every first-level workspace reaches the
    /// registry, and only those.
    #[test]
    fn the_catalogue_registers_exactly_the_first_level_workspaces() {
        register_both_catalogs();
        let mut names: Vec<String> = ferris_core::workspaces::registered_workspaces()
            .iter()
            .map(|ws| ws.name.clone())
            .collect();
        names.sort();
        let expected: Vec<String> = expected_workspaces()
            .into_iter()
            .map(str::to_string)
            .collect();
        assert_eq!(names, expected);
    }

    /// Every built-in workspace is filed under the host's single **Ferris**
    /// folder, so the grid shows one grouped icon instead of nine loose ones.
    #[test]
    fn the_framework_workspaces_are_grouped_under_the_ferris_folder() {
        register_both_catalogs();

        let folders = ferris_core::workspaces::registered_folders();
        let ferris = folders
            .iter()
            .find(|folder| folder.name == ferris_core::workspaces::FERRIS_FOLDER)
            .expect("the host declares the Ferris folder");
        assert_eq!(ferris.label, "Ferris");
        assert_eq!(
            ferris.icon.as_deref(),
            Some(ferris_core::workspaces::FERRIS_LOGO_SVG)
        );

        let layout = ferris_api::desk::build_layout(None);
        let folder = layout
            .icons
            .iter()
            .find(|icon| icon.id == ferris_core::workspaces::FERRIS_FOLDER)
            .expect("the Ferris folder reaches the desk grid");
        assert!(folder.is_folder());
        let mut members: Vec<&str> = folder.items.iter().map(|icon| icon.id.as_str()).collect();
        members.sort_unstable();
        assert_eq!(members, expected_workspaces());
    }

    /// A declared group survives the projection to the wire, and the DocType
    /// links inside it are drawn — the DocType catalogue registered first, so
    /// the dead-link filter keeps them.
    #[test]
    fn declared_groups_reach_the_wire_with_their_links() {
        register_both_catalogs();
        let layout = ferris_api::desk::build_layout(None);
        let build = layout
            .workspaces
            .iter()
            .find(|ws| ws.name == "build")
            .expect("the Build workspace is declared");
        let customization = build
            .items
            .iter()
            .find(|item| item.kind == "group" && item.label == "Customization")
            .expect("the Customization group reaches the wire");
        assert!(
            customization
                .children
                .iter()
                .any(|item| item.doctype.as_deref() == Some("Custom Field")),
            "the group still holds its links"
        );
    }

    /// The three seeds (one, two and many links) are different shapes, fit the
    /// desktop 64 × 36 stage cells, and all carry an action button.
    #[test]
    fn builtin_templates_vary_and_fit_the_desktop_grid() {
        let one = vec![("A".to_string(), "A".to_string())];
        let two = vec![
            ("A".to_string(), "A".to_string()),
            ("B".to_string(), "B".to_string()),
        ];
        let many = vec![
            ("A".to_string(), "A".to_string()),
            ("B".to_string(), "B".to_string()),
            ("C".to_string(), "C".to_string()),
        ];
        let shapes = [
            super::builtin_widgets("one", &one),
            super::builtin_widgets("two", &two),
            super::builtin_widgets("many", &many),
        ];
        for widgets in &shapes {
            assert!(widgets.iter().any(|w| w.widget == "host.action"));
            for widget in widgets {
                assert!(widget.span.unwrap_or(1) <= 64, "{} span", widget.id);
                assert!(widget.rows.unwrap_or(1) <= 36, "{} rows", widget.id);
            }
        }
        let ids: Vec<Vec<&str>> = shapes
            .iter()
            .map(|widgets| widgets.iter().map(|w| w.id.as_str()).collect())
            .collect();
        assert_ne!(
            ids[0], ids[1],
            "one link and two links use different layouts"
        );
        assert_ne!(
            ids[1], ids[2],
            "two links and many links use different layouts"
        );
    }

    /// A workspace with DocType links gets a builtin dashboard with stat cards
    /// and a recent-rows table, mounted at `/board/<name>`.
    #[test]
    fn builtin_dashboards_are_generated_for_workspaces_with_links() {
        register_both_catalogs();
        let reg = super::register_builtin_dashboards();
        for warning in &reg.warnings {
            eprintln!("builtin dashboard warning: {warning}");
        }
        let dashboards = ferris_core::ui_extensions::registered_dashboards();
        let build = dashboards
            .iter()
            .find(|d| d.id == "build")
            .expect("a builtin dashboard is generated for the Build workspace");
        assert_eq!(build.route, "/board/build");
        assert!(build.widgets.iter().any(|w| w.widget == "host.stat"));
        assert!(build.widgets.iter().any(|w| w.widget == "host.table"));
        let links = build
            .widgets
            .iter()
            .find(|w| w.widget == "host.links")
            .expect("the board carries the workspace links");
        assert_eq!(
            links.params[0],
            ("workspace".to_string(), "build".to_string())
        );
        assert_eq!(build.widgets[0].widget, "host.links", "links come first");
        assert!(
            build.widgets.iter().any(|w| w.widget == "host.action"),
            "the builtin board carries action buttons"
        );
        let table = build
            .widgets
            .iter()
            .find(|w| w.widget == "host.table")
            .expect("the board carries a table");
        assert_eq!(
            table.rows,
            Some(6),
            "six desktop rows keep the table compact and derive eleven mobile rows"
        );
    }
}
