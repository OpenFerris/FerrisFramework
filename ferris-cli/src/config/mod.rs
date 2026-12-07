//! CLI Configuration
//!
//! One module per config section; this module only declares them and re-exports
//! the public names, so every `crate::config::Thing` path keeps resolving.

mod auth;
mod cli;
mod database;
mod defaults;
mod files;
mod i18n;
mod load;
mod project;
mod redis;
mod runtime;
mod server;
mod types;
mod wasm;

pub use auth::AuthConfig;
pub use cli::CliSettings;
pub use database::DatabaseConfig;
pub(crate) use database::SERVER_MIN_CONNECTIONS;
pub use files::FilesConfig;
pub use i18n::{I18nConfig, merge_installed_app_catalogues};
pub(crate) use load::find_bench_root;
pub use project::ProjectConfig;
pub use redis::{RedisConfig, redact_url};
pub use runtime::{DEFAULT_WORKER_STACK_MB, MIN_WORKER_STACK_MB, RuntimeConfig};
pub use server::ServerConfig;
pub use types::{CliConfig, ConfigSource, EnvOverrides};
pub use wasm::{AppRuntimeConfig, WasmConfig};

pub(crate) use load::merge_toml;

#[cfg(test)]
mod tests;
