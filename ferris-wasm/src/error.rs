use thiserror::Error;

/// The classified kind of a guest-returned plugin error, mirroring the WIT
/// `types::error` variant. The HTTP-facing host maps each kind to a status
/// without guessing from free text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PluginErrorKind {
    /// 404 — the resource does not exist.
    NotFound,
    /// 403 — the caller may not perform the action.
    PermissionDenied,
    /// 422 — the request is rejected on validation.
    ValidationFailed,
    /// 409 — the operation conflicts with the current state.
    Conflict,
    /// 429 — rate limited; payload is the retry-after delay in seconds.
    RateLimited(u32),
    /// 504 — the operation did not complete in time.
    Timeout,
    /// 501 — the host understands the request but cannot honour this shape, or
    /// lacks the subsystem it needs.
    Unsupported,
    /// 501 — the host has no implementation of the surface at all. Distinct
    /// from [`Self::Unsupported`]: nothing exists to widen or configure.
    Unimplemented,
    /// 500 — the plugin failed internally.
    Internal,
}

impl PluginErrorKind {
    /// The HTTP status code the host maps this kind to.
    #[must_use]
    pub const fn status(&self) -> u16 {
        match self {
            Self::NotFound => 404,
            Self::PermissionDenied => 403,
            Self::ValidationFailed => 422,
            Self::Conflict => 409,
            Self::RateLimited(_) => 429,
            Self::Timeout => 504,
            Self::Unsupported | Self::Unimplemented => 501,
            Self::Internal => 500,
        }
    }
}

/// Errors surfaced by the WASM runtime.
#[derive(Debug, Error)]
pub enum WasmError {
    #[error("wasmtime error: {0}")]
    Wasmtime(#[from] wasmtime::Error),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("plugin `{0}` was not found in the plugins directory")]
    PluginNotFound(String),

    /// A host service answered with the shared taxonomy (a document write, a
    /// permission denial, a storage failure).
    #[error("host service error: {0}")]
    Core(#[from] ferris_core::Error),

    #[error("plugin `{name}` failed to instantiate: {source}")]
    Instantiate {
        name: String,
        #[source]
        source: wasmtime::Error,
    },

    #[error("plugin `{name}` trap while calling `{call}`: {source}")]
    Trap {
        name: String,
        call: &'static str,
        #[source]
        source: wasmtime::Error,
    },

    #[error(
        "plugin `{name}` exceeded its {budget_ms} ms `{call}` budget; the epoch deadline interrupted the guest"
    )]
    Timeout {
        name: String,
        call: &'static str,
        /// Wall-clock budget the deadline represented. Derived from the tick
        /// count and the runtime's `epoch_increment_ms`; never zero.
        budget_ms: u64,
    },

    #[error("invalid runtime configuration: {message}")]
    InvalidConfig { message: String },

    #[error("plugin `{name}` rejected `{call}`: {kind:?}: {message}")]
    PluginError {
        name: String,
        call: &'static str,
        /// The typed kind the guest returned (`types::error`), mapped to an
        /// HTTP status by [`PluginErrorKind::status`].
        kind: PluginErrorKind,
        message: String,
    },

    #[error(
        "virtual DocType `{doctype}` was re-entered from inside its own `virtual-call` on this instance"
    )]
    VirtualReentry { doctype: String },

    #[error("the virtual-call envelope for `{doctype}` is not valid JSON: {message}")]
    VirtualPayload { doctype: String, message: String },

    #[error(
        "virtual field `{doctype}.{field}` was re-entered from inside its own `virtual-field` on this instance"
    )]
    VirtualFieldReentry { doctype: String, field: String },

    #[error("the virtual-field envelope for `{doctype}.{field}` is not valid JSON: {message}")]
    VirtualFieldPayload {
        doctype: String,
        field: String,
        message: String,
    },

    #[error(
        "virtual fields of `{doctype}` were re-entered from inside their own `virtual-fields` on this instance"
    )]
    VirtualFieldsReentry { doctype: String },

    #[error("the virtual-fields envelope for `{doctype}` is not valid JSON: {message}")]
    VirtualFieldsPayload { doctype: String, message: String },

    #[error("plugin `{name}` stayed busy for {seconds}s; the call was not started")]
    PluginBusy { name: String, seconds: u64 },

    #[error("job principal `{user_id}` does not exist; the job was not started")]
    UnknownPrincipal { user_id: String },

    #[error(
        "plugin `{name}` tried to re-enter `{call}` on an instance this task is already running; \
         the call was refused instead of waiting on its own store lock"
    )]
    Reentrant { name: String, call: &'static str },

    #[error(
        "plugin `{name}` uses the threads proposal (shared memory or atomics), but the runtime has threads disabled"
    )]
    ThreadsDisabled { name: String },

    #[error("the runtime has no threaded engine")]
    ThreadsEngineUnavailable,

    #[error("plugin `{name}` could not be scanned for threads: {source}")]
    SharedMemoryScan {
        name: String,
        #[source]
        source: crate::sandbox::SharedMemoryScanError,
    },

    #[error("plugin `{name}` declares {shared} bytes of shared memory, above the {limit}-byte cap")]
    SharedMemoryLimit {
        name: String,
        shared: u128,
        limit: usize,
    },

    #[error("plugin `{name}` uses shared memory but its descriptor does not declare `threads`")]
    ThreadsNotDeclared { name: String },

    #[error("plugin `{name}` uses shared memory but the operator did not approve `threads`")]
    ThreadsNotApproved { name: String },
}

impl WasmError {
    /// The HTTP status backing this error, when one is known: plugin rejects
    /// map to their typed kind (including the `501` of `unsupported` /
    /// `unimplemented`), traps to a server error. `None` for host-side
    /// failures the caller should keep treating as "the plugin could not serve
    /// this request" (e.g. no plugin loaded / name mismatch).
    #[must_use]
    pub const fn status(&self) -> Option<u16> {
        match self {
            Self::PluginError { kind, .. } => Some(kind.status()),
            Self::Timeout { .. } => Some(504),
            // A plugin that re-entered its own busy instance (or stayed busy
            // for the whole wait budget) is temporarily unavailable, not a
            // defect in the request: 503 tells the caller to retry.
            Self::PluginBusy { .. } | Self::Reentrant { .. } => Some(503),
            Self::Trap { .. } => Some(500),
            _ => None,
        }
    }

    /// Whether this is the host's epoch deadline interrupting a runaway or
    /// slow guest call, as opposed to a genuine guest fault.
    ///
    /// The distinction matters at the HTTP boundary: a timeout is a `504` the
    /// caller may retry, a trap is a `500`. It is read from the typed error,
    /// never from the message text. [`Self::Timeout`] is produced directly by
    /// [`crate::plugin::Plugin`]'s entry points; a raw [`Self::Trap`] carrying
    /// `Trap::Interrupt` is still recognised for callers that construct one
    /// (the legacy probes and the recovery path).
    #[must_use]
    pub fn is_timeout(&self) -> bool {
        match self {
            Self::Timeout { .. } => true,
            Self::Trap { source, .. } => is_epoch_interrupt(source),
            _ => false,
        }
    }
}

/// Whether a wasmtime error is the epoch clock interrupting the guest,
/// walking the source chain.
///
/// The interruption may be the top-level error or a source of the error the
/// concurrent event loop wraps it in; the classification must not depend on
/// which layer surfaced it.
pub(crate) fn is_epoch_interrupt(error: &wasmtime::Error) -> bool {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error.as_ref());
    while let Some(current) = source {
        if let Some(trap) = current.downcast_ref::<wasmtime::Trap>() {
            return matches!(trap, wasmtime::Trap::Interrupt);
        }
        source = current.source();
    }
    false
}

pub type Result<T> = std::result::Result<T, WasmError>;

#[cfg(test)]
mod tests {
    use super::{PluginErrorKind, WasmError};

    /// An expired epoch budget is the typed timeout (504), not the generic
    /// trap (500): the HTTP caller may retry it, and the virtual-provider
    /// bridge reads it as a retryable failure.
    #[test]
    fn an_expired_budget_is_a_typed_504() {
        let error = WasmError::Timeout {
            name: "app".to_string(),
            call: "handle-job",
            budget_ms: 1_000,
        };
        assert_eq!(error.status(), Some(504));
        assert!(error.is_timeout());
        assert!(error.to_string().contains("1000 ms"));
    }

    /// A re-entrant call (or a pool that waited out its budget) is a retryable
    /// service-unavailable, not a 500: the instance is busy, not broken.
    #[test]
    fn a_busy_or_reentrant_plugin_is_a_typed_503() {
        let reentrant = WasmError::Reentrant {
            name: "app".to_string(),
            call: "handle-request",
        };
        assert_eq!(reentrant.status(), Some(503));
        assert!(reentrant.to_string().contains("re-enter"));

        let busy = WasmError::PluginBusy {
            name: "app".to_string(),
            seconds: 5,
        };
        assert_eq!(busy.status(), Some(503));
    }

    /// `types.error` declares `unsupported`/`unimplemented` as `501`, not as a
    /// variant of the plugin's own internal failure. The status comes from the
    /// typed kind, and the message the guest sent is preserved.
    #[test]
    fn unsupported_and_unimplemented_are_typed_501() {
        for kind in [PluginErrorKind::Unsupported, PluginErrorKind::Unimplemented] {
            assert_eq!(kind.status(), 501);
            let error = WasmError::PluginError {
                name: "app".to_string(),
                call: "handle-request",
                kind,
                message: "the host cannot honour this surface".to_string(),
            };
            assert_eq!(error.status(), Some(501));
            assert!(
                error
                    .to_string()
                    .contains("the host cannot honour this surface")
            );
        }
    }
}
