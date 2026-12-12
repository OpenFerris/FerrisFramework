//! The `capability:<name>` route token, in one place.
//!
//! A capability route is an app-declared endpoint that a caller reaches with a
//! bearer token the operator provisions in `tabAppConfig` under
//! `route.<capability>.token`. Two dispatch paths (`plugin_routes` and
//! `process_routes`) used to read and compare that token with their own SQL and
//! their own status policy: one answered `403` when the app had never
//! provisioned the key, the other answered `401`, and only one compared in
//! constant time. This module is the single owner of that decision.

use axum::http::StatusCode;
use ferris_core::Value;
use ferris_db::{Db, Stmt};
use ferris_wasm::CONFIG_TABLE;
use tracing::{error, warn};

/// Read the token the app provisioned for `capability`.
///
/// `Ok(None)` means the app declares `capability:<name>` but never set the
/// key. That is an operator error, not a bad credential: the caller gets
/// `403`, because `401` would tell them to retry with a token that cannot
/// exist.
///
/// # Errors
///
/// `500` when the config table cannot be read: an authorization decision is
/// never guessed from a storage fault.
pub(super) async fn provisioned_token(
    db: &Db,
    app: &str,
    capability: &str,
) -> Result<Option<String>, StatusCode> {
    let key = format!("route.{capability}.token");
    let row = db
        .fetch_optional(&Stmt::new(
            format!("SELECT value FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
            vec![Value::from(app), Value::from(key.as_str())],
        ))
        .await
        .map_err(|error| {
            error!(app, %key, %error, "reading the capability token failed");
            StatusCode::INTERNAL_SERVER_ERROR
        })?;
    Ok(row.and_then(|row| row.opt_str("value")))
}

/// Compare the supplied bearer token with the provisioned one.
///
/// The lengths are compared first (a length is not a secret); the byte loop has
/// no early exit, so the time does not tell an attacker how far a guess matched.
pub(super) fn token_matches(supplied: &str, expected: &str) -> bool {
    let (a, b) = (supplied.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// The whole capability gate: provisioned key, then constant-time compare.
///
/// Returns the same status both dispatch paths publish: `403` when the app
/// never provisioned the key, `401` when the token does not match.
///
/// # Errors
///
/// Propagates the `403`/`401`/`500` the caller must answer with.
pub(super) async fn authorize_capability(
    db: &Db,
    app: &str,
    capability: &str,
    supplied: Option<&str>,
) -> Result<(), StatusCode> {
    let Some(expected) = provisioned_token(db, app, capability).await? else {
        warn!(app, capability, "capability route has no provisioned token");
        return Err(StatusCode::FORBIDDEN);
    };
    if token_matches(supplied.unwrap_or_default(), &expected) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

#[cfg(test)]
mod tests {
    use super::token_matches;

    #[test]
    fn only_the_exact_token_matches() {
        assert!(token_matches("s3cret", "s3cret"));
        assert!(!token_matches("s3cret", "s3creT"));
        assert!(!token_matches("", "s3cret"));
        assert!(!token_matches("s3cret-and-more", "s3cret"));
    }
}
