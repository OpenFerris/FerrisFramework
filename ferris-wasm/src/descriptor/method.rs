//! The API method an app defines in its fixtures.

use serde::Serialize;

/// One API method an app defines in `fixtures/*.json` (`Method` DocType).
///
/// The app serves the method through its `handle-request` export at the
/// reserved `/api/method/<name>` route; the host registers it on the
/// framework's `/api/method/<name>` whitelist endpoint.
#[derive(Debug, Clone, Serialize)]
pub struct MethodSpec {
    pub name: String,
    pub params: Vec<(String, String)>,
    pub returns: String,
    pub description: String,
    /// The declaration replaces the handler of the method with the same name
    /// (requires the `overrides` capability).
    pub overrides: bool,
}
