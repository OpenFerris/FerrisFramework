//! Sandboxed Rhai scripts for **Server Script** (document events and API
//! calls) and **Script Report**.
//!
//! The crate is pure computation: no network, no filesystem, no database and
//! no async runtime. A host supplies the few things a script may touch — a
//! document field map or a synchronous [`ScriptSql`] query — and decides when
//! to run it (the server uses `spawn_blocking`/`block_in_place`).
//!
//! ```no_run
//! use std::collections::HashMap;
//! use ferris_core::Value;
//! use ferris_script::ScriptEngine;
//!
//! let engine = ScriptEngine::new();
//! let mut fields = HashMap::new();
//! fields.insert("status".to_string(), Value::from("open"));
//! let outcome = engine
//!     .run_event(r#"set_value("status", "done"); log("moved");"#, &fields)
//!     .expect("sandboxed script");
//! assert_eq!(outcome.changed_fields["status"], Value::from("done"));
//! ```
//!
//! The default budgets are one million operations, a 2 s wall-clock deadline,
//! 32 call levels, a 1 MiB string, 100 000 array elements, 10 000 map entries
//! and 256 KiB of source text. All are configurable through [`ScriptLimits`],
//! but no budget may be disabled by a script author.
//!
//! # Sandbox
//!
//! Every run builds a fresh `rhai::Engine` over Rhai's standard package. There
//! is no module resolver, `import`/`export`/`eval` are disabled keywords and
//! the only registered functions are the helpers documented per entry point
//! (`get_value`, `set_value`, `log`, `abort`, `query`). `print`/`debug` are
//! redirected to the run's log buffer instead of stdout.

#![forbid(unsafe_code)]

// `serde` is used through `rhai::serde` (its feature is what enables the
// bridge); the crate itself has no direct macro/derive use.
use serde as _;

mod engine;
mod error;
#[cfg(feature = "module")]
pub mod module;
mod report;
mod sql;

#[cfg(test)]
mod tests;

pub use engine::{EventOutcome, ScriptEngine, ScriptLimits, ValueOutcome};
pub use error::ScriptError;
#[cfg(feature = "module")]
pub use module::ScriptModule;
pub use report::{ScriptColumn, ScriptReport};
pub use sql::{ScriptSql, SqlRows};
