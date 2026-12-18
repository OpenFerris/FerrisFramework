//! Adaptation of the remaining WIT declarations (themes and website routes)
//! onto the `ferris-core` registry specs. Folders, workspaces, form views,
//! widgets, dashboards, methods and routes are fixture-backed DocTypes now.

use ferris_core::themes::ThemeSpec;
use ferris_core::ui_extensions::{WebsiteRouteSpec, WebsiteSpec};

use crate::ferris::framework::descriptor_ui::{Theme, WebsiteRoute};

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
