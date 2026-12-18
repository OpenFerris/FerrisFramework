//! Wire shapes that cross the Desk boundary.
//!
//! They live here, not in `desk-ports`, so the ports depend on the core and not
//! the other way round. JSON is the only format: the same shapes go over
//! `fetch`, over Tauri IPC and over the sidecar's loopback HTTP.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// One request the adapter must perform.
// `serde_json::Value` carries floats, so the type cannot be `Eq`.
#[allow(clippy::derive_partial_eq_without_eq)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ApiRequest {
    /// `GET`, `POST`, `PUT`, `PATCH` or `DELETE`.
    pub method: String,
    /// Path including the query string (`/api/resource/Task?limit=20`).
    pub path: String,
    #[serde(default)]
    pub body: Option<Value>,
}

impl ApiRequest {
    #[must_use]
    pub fn get(path: impl Into<String>) -> Self {
        Self {
            method: "GET".to_string(),
            path: path.into(),
            body: None,
        }
    }

    #[must_use]
    pub fn post(path: impl Into<String>, body: Value) -> Self {
        Self {
            method: "POST".to_string(),
            path: path.into(),
            body: Some(body),
        }
    }

    #[must_use]
    pub fn put(path: impl Into<String>, body: Value) -> Self {
        Self {
            method: "PUT".to_string(),
            path: path.into(),
            body: Some(body),
        }
    }

    #[must_use]
    pub fn delete(path: impl Into<String>) -> Self {
        Self {
            method: "DELETE".to_string(),
            path: path.into(),
            body: None,
        }
    }
}

/// One response, already decoded from JSON by the adapter.
// `serde_json::Value` carries floats, so the type cannot be `Eq`.
#[allow(clippy::derive_partial_eq_without_eq)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ApiResponse {
    pub status: u16,
    #[serde(default)]
    pub body: Value,
}

impl ApiResponse {
    #[must_use]
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }
}
