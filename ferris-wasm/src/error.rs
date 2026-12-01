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

    #[error("wasmtime compile cache unavailable: {0}")]
    CompileCache(#[source] anyhow::Error),

    #[error("plugin `{0}` was not found in the plugins directory")]
    PluginNotFound(String),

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

    #[error("plugin `{name}` stayed busy for {seconds}s; the call was not started")]
    PluginBusy { name: String, seconds: u64 },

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
    /// map to their typed kind, traps to a server error. `None` for host-side
    /// failures the caller should keep treating as "the plugin could not serve
    /// this request" (e.g. no plugin loaded / name mismatch).
    #[must_use]
    pub const fn status(&self) -> Option<u16> {
        match self {
            Self::PluginError { kind, .. } => Some(kind.status()),
            Self::Trap { .. } => Some(500),
            _ => None,
        }
    }

    /// Whether a trap is the host's epoch deadline interrupting a runaway or
    /// slow guest call, as opposed to a genuine guest fault.
    ///
    /// The distinction matters at the HTTP boundary: a timeout is a `504` the
    /// caller may retry, a trap is a `500`. It is read from the typed trap, not
    /// from the message text.
    #[must_use]
    pub fn is_timeout(&self) -> bool {
        match self {
            Self::Trap { source, .. } => matches!(
                source.downcast_ref::<wasmtime::Trap>(),
                Some(wasmtime::Trap::Interrupt)
            ),
            _ => false,
        }
    }
}

pub type Result<T> = std::result::Result<T, WasmError>;
