//! `[database]` section.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Connections `ferris serve` keeps open for the life of the process.
///
/// It is a *desired* minimum, not a hard requirement: the server clamps it to
/// the pool's effective ceiling. SQLite is a single-writer database, so that
/// ceiling is one and the minimum becomes one instead of failing the boot.
pub(crate) const SERVER_MIN_CONNECTIONS: u32 = 5;

#[derive(Clone, Serialize, Deserialize)]
pub struct DatabaseConfig {
    pub r#type: String,
    pub host: String,
    pub port: u16,
    pub name: String,
    pub user: String,
    pub password: String,
    pub max_connections: u32,
    pub ssl_mode: String,
    /// Statements slower than this are logged (`0` disables the check).
    #[serde(default = "default_slow_query_ms")]
    pub slow_query_ms: u64,
}

/// Default slow-query threshold, kept in sync with `ferris_core`.
fn default_slow_query_ms() -> u64 {
    500
}

impl fmt::Debug for DatabaseConfig {
    /// N3: `#[derive(Debug)]` dumped `password` in plaintext — a panic
    /// path or a stray `{:?}` in a log leaked the database credential, while
    /// `ferris config show` redacted it at display time. The type itself must
    /// be safe to formats.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DatabaseConfig")
            .field("type", &self.r#type)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("name", &self.name)
            .field("user", &self.user)
            .field("password", &"<redacted>")
            .field("max_connections", &self.max_connections)
            .field("ssl_mode", &self.ssl_mode)
            .field("slow_query_ms", &self.slow_query_ms)
            .finish()
    }
}
