//! `[runtime]` section: the stack of the tokio worker threads.
//!
//! A document write that runs a guest's `data.apply` batch overflows the 2 MiB
//! stack a tokio worker gets by default once the post-commit hooks enter the
//! wasm host. The fix is a larger stack on the runtime the server and the
//! commands build, not a deeper recursion budget: the engine's apply future is
//! one large state machine and a debug build leaves very little headroom.
//!
//! **16 MiB is the default and the recommended minimum.** A smaller value is
//! accepted only when the operator writes it explicitly (it is a deliberate
//! trade, e.g. on a memory-constrained box) and is reported by `ferris
//! doctor`/`ferris info`; [`MIN_WORKER_STACK_MB`] is the hard floor below which
//! the runtime is not built at all.
//!
//! The incident reproduced with `RUST_MIN_STACK=64 MiB`, which was a blunt
//! workaround for the unboxed engine future; with the host boxing that future
//! 16 MiB is the tested default. The knob stays configurable because an app
//! with a deeper hook chain can still need more — raising it is safe, lowering
//! it below 16 is not the fix.
//!
//! An explicit `thread_stack_size` overrides `RUST_MIN_STACK`, so the old
//! `RUST_MIN_STACK=67108864` workaround no longer applies: use
//! `FERRIS_WORKER_STACK_MB`/`[runtime] worker_stack_mb` instead.

use serde::{Deserialize, Serialize};

/// Stack every tokio worker thread gets unless the operator says otherwise.
pub const DEFAULT_WORKER_STACK_MB: usize = 16;

/// Hard floor. The Rust standard library gives a thread 2 MiB; a tokio runtime
/// configured below that would make the overflow the default instead of the
/// exception, so it is refused.
pub const MIN_WORKER_STACK_MB: usize = 2;

/// `[runtime]` keys.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeConfig {
    /// Stack size, in mebibytes, for every worker thread of the process
    /// runtime: the server's async workers and the runtime a command builds for
    /// its blocking work.
    #[serde(default = "default_worker_stack_mb")]
    pub worker_stack_mb: usize,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            worker_stack_mb: DEFAULT_WORKER_STACK_MB,
        }
    }
}

pub(super) const fn default_worker_stack_mb() -> usize {
    DEFAULT_WORKER_STACK_MB
}

impl RuntimeConfig {
    /// Check the configured value and return it in bytes.
    ///
    /// # Errors
    ///
    /// Returns the operator-facing message when the value is below
    /// [`MIN_WORKER_STACK_MB`] or when its byte count would overflow `usize`
    /// (zero and wrapped values are what `thread_stack_size` cannot accept).
    pub fn stack_bytes(&self) -> Result<usize, String> {
        if self.worker_stack_mb < MIN_WORKER_STACK_MB {
            return Err(format!(
                "[runtime] worker_stack_mb={} is below the {} MiB minimum; \
                 a smaller stack is what the `data.apply` overflow already needs \
                 to be avoided",
                self.worker_stack_mb, MIN_WORKER_STACK_MB
            ));
        }
        self.worker_stack_mb
            .checked_mul(1024 * 1024)
            .ok_or_else(|| {
                format!(
                    "[runtime] worker_stack_mb={} does not fit in a usize byte count",
                    self.worker_stack_mb
                )
            })
    }

    /// `None` when the configured size is the recommended one; `Some` with the
    /// warning an operator should see when it is not.
    #[must_use]
    pub fn below_default_warning(&self) -> Option<String> {
        (self.worker_stack_mb < DEFAULT_WORKER_STACK_MB).then(|| {
            format!(
                "[runtime] worker_stack_mb={} is below the {} MiB default; \
                 deep `data.apply`/post-commit paths may overflow the worker stack",
                self.worker_stack_mb, DEFAULT_WORKER_STACK_MB
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_is_sixteen_mebibytes() {
        let config = RuntimeConfig::default();
        assert_eq!(config.worker_stack_mb, 16);
        assert_eq!(
            config.stack_bytes().expect("default is valid"),
            16 * 1024 * 1024
        );
        assert!(config.below_default_warning().is_none());
    }

    #[test]
    fn a_stack_below_the_floor_is_refused() {
        let config = RuntimeConfig { worker_stack_mb: 1 };
        let error = config.stack_bytes().expect_err("1 MiB is below the floor");
        assert!(error.contains("minimum"), "{error}");
    }

    #[test]
    fn a_smaller_explicit_stack_warns_but_is_valid() {
        let config = RuntimeConfig { worker_stack_mb: 8 };
        assert_eq!(
            config.stack_bytes().expect("8 MiB is allowed"),
            8 * 1024 * 1024
        );
        let warning = config
            .below_default_warning()
            .expect("below the default is worth reporting");
        assert!(warning.contains('8'), "{warning}");
        assert!(warning.contains("16"), "{warning}");
    }

    #[test]
    fn a_byte_count_that_would_wrap_is_refused() {
        let config = RuntimeConfig {
            worker_stack_mb: usize::MAX,
        };
        assert!(config.stack_bytes().is_err());
    }
}
