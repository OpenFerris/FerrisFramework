//! Guest errors → the host's typed error taxonomy.

use crate::error::{PluginErrorKind, WasmError};

/// Split a guest-returned WIT `types::error` into its typed kind and payload,
/// so the host can surface the HTTP status the guest chose and the message.
fn wit_error_parts(error: &crate::ferris::framework::types::Error) -> (PluginErrorKind, String) {
    use crate::ferris::framework::types::Error as WitError;
    match error {
        WitError::NotFound(message) => (PluginErrorKind::NotFound, message.clone()),
        WitError::PermissionDenied(message) => (PluginErrorKind::PermissionDenied, message.clone()),
        WitError::ValidationFailed(message) => (PluginErrorKind::ValidationFailed, message.clone()),
        WitError::Conflict(message) => (PluginErrorKind::Conflict, message.clone()),
        WitError::RateLimited(retry_after) => (
            PluginErrorKind::RateLimited(*retry_after),
            "rate limited".to_string(),
        ),
        WitError::Timeout(message) => (PluginErrorKind::Timeout, message.clone()),
        // `unsupported`/`unimplemented` are the host's 501 report. A guest that
        // returns one is stating the same thing about the surface it serves, so
        // the kind and the message travel unchanged instead of degrading to a
        // 500.
        WitError::Unsupported(message) => (PluginErrorKind::Unsupported, message.clone()),
        WitError::Unimplemented(message) => (PluginErrorKind::Unimplemented, message.clone()),
        WitError::Internal(message) => (PluginErrorKind::Internal, message.clone()),
    }
}

/// The typed error payload a guest-returned `types::error` carries, as a
/// `PluginError` the host's HTTP layer maps to a status.
pub(super) fn plugin_error(
    name: &str,
    call: &'static str,
    error: &crate::ferris::framework::types::Error,
) -> WasmError {
    let (kind, message) = wit_error_parts(error);
    WasmError::PluginError {
        name: name.to_string(),
        call,
        kind,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::plugin_error;
    use crate::PluginErrorKind;
    use crate::ferris::framework::types::Error as WitError;

    /// A guest-returned `unsupported`/`unimplemented` keeps its 501 kind and its
    /// message; folding either into `internal` would report a 500 the guest
    /// never chose.
    #[test]
    fn unsupported_and_unimplemented_keep_their_501_kind() {
        for (error, expected) in [
            (
                WitError::Unsupported("no udp on this host".to_string()),
                PluginErrorKind::Unsupported,
            ),
            (
                WitError::Unimplemented("no process runner".to_string()),
                PluginErrorKind::Unimplemented,
            ),
        ] {
            let mapped = plugin_error("app", "handle-request", &error);
            let crate::WasmError::PluginError { kind, message, .. } = mapped else {
                panic!("a guest error must map to `WasmError::PluginError`");
            };
            assert_eq!(kind, expected);
            assert_eq!(kind.status(), 501);
            assert!(
                message.contains("no ")
                    && (message.contains("udp") || message.contains("process")),
                "the guest message must travel unchanged: {message}"
            );
        }
    }
}
