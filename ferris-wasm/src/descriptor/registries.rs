//! Adaptation of the declared themes, folders, workspaces, form views,
//! dashboards and website onto the `ferris-core` registry specs.

use std::collections::HashMap;

use tracing::warn;

use ferris_core::themes::ThemeSpec;
use ferris_core::ui_extensions::{
    DashboardSpec, DashboardStyle, GridSizeSpec, StyleSpec, UiExtensionSpec, WebsiteRouteSpec,
    WebsiteSpec, WidgetDefSpec, WidgetInstanceSpec,
};
use ferris_core::workspaces::{WorkspaceFolderSpec, WorkspaceItemSpec, WorkspaceSpec};

use crate::ferris::framework::descriptor_ui::{
    Dashboard, DashboardStyle as WitDashboardStyle, Folder, FormView, GridSize,
    StyleSpec as WitStyleSpec, Theme, WebsiteRoute, WidgetDef, WidgetInstance, Workspace,
    WorkspaceItem,
};

impl From<&Theme> for ThemeSpec {
    fn from(theme: &Theme) -> Self {
        Self {
            id: theme.id.clone(),
            label: theme.label.clone(),
            dark: theme.dark,
            vars: theme.vars.clone(),
        }
    }
}

impl From<&Folder> for WorkspaceFolderSpec {
    fn from(folder: &Folder) -> Self {
        Self {
            name: folder.name.clone(),
            label: folder.label.clone(),
            icon: folder.icon.clone(),
        }
    }
}

/// One declared workspace, with the flattened WIT item rows rebuilt into the
/// nested tree `ferris-core` expects.
#[must_use]
pub fn workspace_spec(workspace: &Workspace) -> WorkspaceSpec {
    WorkspaceSpec {
        name: workspace.name.clone(),
        label: workspace.label.clone(),
        module: workspace.module.clone(),
        icon: workspace.icon.clone(),
        folder: workspace.folder.clone(),
        items: workspace_item_tree(&workspace.items),
    }
}

/// The **only** slot the Solid Desk mounts (ADR 0007): it replaces the body of
/// a `DocType` form, never the route, top bar, save or permissions.
pub const DESK_MOUNTED_SLOT: &str = "form.view";

/// One declared form view, adapted to the spec type `ferris-core`'s registry
/// (`register_app_ui`) stores and the Desk mounts into `form.view`.
///
/// `form-view` is the sole declaration of this kind: the contract carries no
/// free-form slot, so there is nothing to drop or warn about here.
#[must_use]
pub fn form_view_spec(view: &FormView) -> UiExtensionSpec {
    UiExtensionSpec {
        slot: DESK_MOUNTED_SLOT.to_string(),
        doctype: view.doctype.clone(),
        component: view.component.clone(),
        label: view.label.clone(),
        props: view.props.clone(),
        requires: view.requires.clone(),
    }
}

/// The WIT footprint hint as the spec shape.
const fn grid_size_spec(size: GridSize) -> GridSizeSpec {
    GridSizeSpec {
        span: size.span,
        rows: size.rows,
    }
}

/// The appearance a WIT `style-spec` declares, projected onto the registry's
/// spec type.
///
/// Field for field and pass-through: the WIT record already has every field
/// optional and the two vocabularies are the same one, so there is nothing to
/// translate — the function exists so the projection is named in one place and a
/// future type change breaks here rather than silently dropping a field.
fn style_spec(style: &WitStyleSpec) -> StyleSpec {
    StyleSpec {
        background: style.background.clone(),
        background_custom: style.background_custom.clone(),
        border_color: style.border_color.clone(),
        border_width: style.border_width,
        border_radius: style.border_radius,
        padding: style.padding,
        shadow: style.shadow.clone(),
    }
}

/// The board appearance a WIT `dashboard-style` declares, projected onto the
/// registry's spec type. Same pass-through reasoning as [`style_spec`].
fn dashboard_style(style: &WitDashboardStyle) -> DashboardStyle {
    DashboardStyle {
        background: style.background.clone(),
        background_custom: style.background_custom.clone(),
        gap_px: style.gap_px,
        columns: style.columns,
        row_height_px: style.row_height_px,
        max_rows: style.max_rows,
        title_full_screen: style.title_full_screen,
    }
}

/// One reusable widget definition, adapted to the spec type the registry
/// stores. These make up the app's contribution to the global widget catalog.
pub fn widget_def_spec(widget: &WidgetDef) -> WidgetDefSpec {
    WidgetDefSpec {
        name: widget.name.clone(),
        label: widget.label.clone(),
        component: widget.component.clone(),
        code_path: widget.code_path.clone(),
        script: widget.script.clone(),
        stylesheet: widget.stylesheet.clone(),
        ssr: widget.ssr.clone(),
        renderer: widget.renderer.clone(),
        version: widget.version.clone(),
        kind: widget.kind.clone(),
        params: widget
            .params
            .iter()
            .map(|p| ferris_core::ui_extensions::WidgetParamSpec {
                name: p.name.clone(),
                label: p.label.clone(),
                value_type: p.value_type.clone(),
                default: p.default.clone(),
                options: p.options.clone(),
                required: p.required,
                description: p.description.clone(),
                group: p.group.clone(),
                placeholder: p.placeholder.clone(),
                depends_on: p.depends_on.clone(),
                read_only: p.read_only,
                hidden: p.hidden,
            })
            .collect(),
        description: widget.description.clone(),
        requires: widget.requires.clone(),
        events: widget.events.clone(),
        icon: widget.icon.clone(),
        category: widget.category.clone(),
        preview: widget.preview.clone(),
        size: widget.size.map(grid_size_spec),
        min: widget.min.map(grid_size_spec),
        style: widget.style.as_ref().map(style_spec),
    }
}

/// One widget *instance* inside a dashboard, adapted to the spec type the
/// registry stores (a reference plus its per-placement configuration).
fn widget_instance_spec(instance: &WidgetInstance) -> WidgetInstanceSpec {
    WidgetInstanceSpec {
        id: instance.id.clone(),
        widget: instance.widget.clone(),
        label: instance.label.clone(),
        params: instance.params.clone(),
        span: instance.span,
        col: instance.col,
        row: instance.row,
        rows: instance.rows,
        style: instance.style.as_ref().map(style_spec),
    }
}

/// One declared dashboard, adapted to the spec type the registry stores.
pub fn dashboard_spec(dashboard: &Dashboard) -> DashboardSpec {
    DashboardSpec {
        id: dashboard.id.clone(),
        label: dashboard.label.clone(),
        route: dashboard.route.clone(),
        default: dashboard.default,
        style: dashboard.style.as_ref().map(dashboard_style),
        widgets: dashboard.widgets.iter().map(widget_instance_spec).collect(),
    }
}

/// The app's website publishing declaration, adapted to the spec type the
/// registry stores.
///
/// The descriptor carries one `website` declaration per route: an empty slice is
/// "no website", never an empty wrapper object.
#[must_use]
pub fn website_spec(routes: &[&WebsiteRoute]) -> WebsiteSpec {
    WebsiteSpec {
        routes: routes
            .iter()
            .map(|route| WebsiteRouteSpec {
                path: route.path.clone(),
                component: route.component.clone(),
                kind: route.kind.clone(),
            })
            .collect(),
    }
}

/// Rebuild the workspace item tree from the flattened `id`/`parent` rows.
///
/// The component model forbids recursive types, so the contract carries rows
/// instead of nested children. Rows are ordered and a `parent` must refer to a
/// row id that appears **earlier**; a row whose parent is dangling or forward
/// is treated as top-level rather than dropped (`register_app_workspaces`
/// normalizes what it stores, and the desk renders the icon on the grid).
fn workspace_item_tree(rows: &[WorkspaceItem]) -> Vec<WorkspaceItemSpec> {
    let specs: Vec<WorkspaceItemSpec> = rows
        .iter()
        .map(|row| WorkspaceItemSpec {
            label: row.label.clone(),
            icon: row.icon.clone(),
            doctype: row.doctype.clone(),
            route: row.route.clone(),
            href: row.href.clone(),
            open_in_new_tab: row.open_in_new_tab,
            children: Vec::new(),
        })
        .collect();

    // Row index by declared id so `parent` links resolve to positions. Rows
    // are ordered, so a parent always precedes its children.
    let index_of: HashMap<u32, usize> = rows
        .iter()
        .enumerate()
        .map(|(i, row)| (row.id, i))
        .collect();
    // Child spec index -> parent spec index, for every *valid* link.
    let mut parents: HashMap<usize, usize> = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        match row.parent {
            None => {}
            Some(parent_id) => match index_of.get(&parent_id).copied() {
                Some(parent) if parent < i => {
                    parents.insert(i, parent);
                }
                _ => {
                    warn!(
                        workspace_item = %row.label,
                        parent = parent_id,
                        "workspace item parent is dangling or not declared earlier; treating it as top-level"
                    );
                }
            },
        }
    }

    // Attach bottom-up instead of recursing. Rows are ordered, so every parent
    // index is below its children: walking from the last row to the first means
    // each row's subtree is already assembled when the row itself is attached.
    // A guest can declare an arbitrarily deep chain, so recursion here would let
    // the component grow the host stack until it overflows; this loop is O(n)
    // and uses only the result vector.
    let mut nodes: Vec<Option<WorkspaceItemSpec>> = specs.into_iter().map(Some).collect();
    for i in (0..nodes.len()).rev() {
        let Some(node) = nodes[i].take() else {
            continue;
        };
        match parents.get(&i).copied() {
            Some(parent) => {
                // `parent < i` was checked above, so the parent slot was not
                // taken yet; a defensive miss keeps the row as a root instead of
                // dropping it.
                match nodes.get_mut(parent).and_then(Option::as_mut) {
                    Some(parent_node) => parent_node.children.push(node),
                    None => nodes[i] = Some(node),
                }
            }
            None => nodes[i] = Some(node),
        }
    }
    // Children were pushed from the last row to the first; restore declaration
    // order per level. Each vector is independent, so one flat pass is enough.
    for node in nodes.iter_mut().flatten() {
        node.children.reverse();
    }
    nodes.into_iter().flatten().collect()
}
