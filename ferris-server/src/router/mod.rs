//! Builds the fused axum router that serves the requested roles on one address.
//!
//! Submodules follow the features that own them: the desk asset/SSR pieces are
//! `web`, the public-site pages/forms are `cms` (`web` implies it), the plugin
//! host (`/plugins`, declared routes, streams) is `wasm`, the socket.io shutdown
//! hook is `realtime`. `auth_layers`, `cors`, `fallback`, `modules`, `notifier`,
//! `oauth`, `security` and `state` are part of the API base and always compile.

mod auth_layers;
mod backups;
pub(crate) mod base_methods;
mod build;
mod capability;
#[cfg(feature = "report")]
mod console;
mod cors;
mod csrf;
#[cfg(feature = "web")]
mod desk;
mod fallback;
mod i18n;
#[cfg(feature = "wasm")]
mod method_bridge;
pub(crate) mod modules;
pub(crate) mod notifier;
mod oauth;
#[cfg(any(feature = "web", feature = "cms"))]
mod pages;
#[cfg(feature = "wasm")]
mod plugin_app;
#[cfg(feature = "wasm")]
mod plugin_error;
#[cfg(feature = "wasm")]
pub(crate) mod plugin_http;
#[cfg(feature = "wasm")]
pub mod plugin_routes;
#[cfg(feature = "wasm")]
mod plugin_stream;
#[cfg(feature = "wasm")]
mod plugins;
pub(crate) mod process_app;
mod process_routes;
#[cfg(feature = "realtime")]
mod realtime;
mod scripts;
mod security;
mod state;
#[cfg(feature = "api")]
mod system;
#[cfg(feature = "web")]
#[cfg(test)]
mod tests;

pub use build::build_router;
#[cfg(feature = "wasm")]
pub use plugin_routes::{DeclaredRouteState, RouteMode, declared_route_router};
pub use state::AppState;
