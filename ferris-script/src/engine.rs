//! The sandboxed Rhai engine.
//!
//! Every script gets a fresh [`rhai::Engine`] configured from [`ScriptLimits`]:
//! no imports, no `eval`, no module resolver and no system access beyond the
//! functions registered below. The engine is deliberately rebuilt per run so
//! two concurrent documents can never share a scope; the standard package is
//! the only global state and Rhai makes it cheap to rebuild.
//!
//! Budgets are layered:
//!
//! * `max_operations` and `max_call_levels` stop a runaway loop or recursion;
//! * `max_string_size`, `max_array_size` and `max_map_size` stop one value from
//!   exhausting memory;
//! * `on_progress` checks a wall-clock deadline, so an operation that is
//!   individually cheap but slow in aggregate still terminates with a clear
//!   error instead of pinning a worker.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use ferris_core::Value;
use rhai::{Array, Dynamic, Engine, EvalAltResult, ImmutableString, Map, Position, Scope};

use crate::ScriptError;
use crate::report::{ScriptColumn, ScriptReport};
use crate::sql::ScriptSql;

/// The script source itself is refused above this size.
const MAX_SCRIPT_BYTES: usize = 256 * 1024;

/// Token carried by `ErrorTerminated` when the script calls `abort`.
const ABORT_MARKER: &str = "ferris-script:abort:";
/// Token carried by `ErrorTerminated` when the deadline expires.
const TIMEOUT_MARKER: &str = "ferris-script:timeout";
/// Prefix for a `query` failure the script engine must not swallow.
const SQL_MARKER: &str = "ferris-script:sql:";
/// `query` was refused before reaching the database (read-only rule, row cap).
const SQL_INVALID: &str = "invalid";
/// `query` reached the database and failed.
const SQL_FAILURE: &str = "failure";

/// Execution budgets of one script.
#[derive(Debug, Clone)]
pub struct ScriptLimits {
    pub max_operations: u64,
    pub max_call_levels: usize,
    pub max_string_size: usize,
    pub max_array_size: usize,
    pub max_map_size: usize,
    pub max_expr_depth: usize,
    pub max_function_expr_depth: usize,
    pub time_limit: Duration,
}

impl Default for ScriptLimits {
    fn default() -> Self {
        Self {
            // One million cheap operations is already far more than a document
            // event needs; a report script gets the same budget.
            max_operations: 1_000_000,
            max_call_levels: 32,
            // 1 MiB is enough for a rendered label or a joined note, and small
            // enough that a bad `"x" * 100000000` fails before allocating.
            max_string_size: 1024 * 1024,
            // A report may hold 10 000 rows; this leaves room for a projection
            // of them without allowing an unbounded accumulator.
            max_array_size: 100_000,
            max_map_size: 10_000,
            max_expr_depth: 64,
            max_function_expr_depth: 64,
            time_limit: Duration::from_secs(2),
        }
    }
}

/// Run scripts under a fixed sandbox.
#[derive(Debug, Clone, Default)]
pub struct ScriptEngine {
    limits: ScriptLimits,
}

/// Result of a document-event script.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EventOutcome {
    /// Fields the script changed, keyed by field name.
    pub changed_fields: HashMap<String, Value>,
    /// Messages emitted through `log(...)`/`print(...)`.
    pub logs: Vec<String>,
}

/// Result of a value/API script.
#[derive(Debug, Clone, PartialEq)]
pub struct ValueOutcome {
    pub value: Value,
    pub logs: Vec<String>,
}

/// Mutable state shared with the Rhai native functions of one run.
#[derive(Default)]
struct RunState {
    original: HashMap<String, Value>,
    values: HashMap<String, Value>,
    logs: Vec<String>,
}

impl RunState {
    fn with_document(fields: &HashMap<String, Value>) -> Self {
        Self {
            original: fields.clone(),
            values: fields.clone(),
            logs: Vec::new(),
        }
    }

    fn push_log(&mut self, message: String) {
        // A script that logs in a loop must not exhaust host memory either.
        if self.logs.len() < 1_000 {
            self.logs.push(message);
        }
    }
}

impl ScriptEngine {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub const fn with_limits(limits: ScriptLimits) -> Self {
        Self { limits }
    }

    #[must_use]
    pub const fn limits(&self) -> &ScriptLimits {
        &self.limits
    }

    /// Parse a script without running it.
    ///
    /// The authoring surface calls this when a `Server Script` or a `Script
    /// Report` row is saved: a syntax error must be a `400` on the write, not a
    /// failure on the next document save or report run. The checks are the
    /// same parser and symbol deny-list the execution paths use; unresolved
    /// function names are runtime errors and are not detected here.
    ///
    /// # Errors
    ///
    /// [`ScriptError::Syntax`] when Rhai cannot parse the source.
    pub fn validate(&self, script: &str) -> Result<(), ScriptError> {
        let state = Arc::new(Mutex::new(RunState::default()));
        let engine = self.base_engine(&state);
        engine
            .compile(script)
            .map(|_| ())
            .map_err(|error| ScriptError::Syntax(error.to_string()))
    }

    /// Run a document-event script against `fields`.
    ///
    /// The script sees `doc` (a map), `get_value(field)`,
    /// `set_value(field, value)`, `log(value)` and `abort(message)`. Direct
    /// assignment (`doc.status = "x"`) is also honoured: the final map is
    /// diffed against the input. `get_value` reflects `set_value` calls, not a
    /// direct map assignment made earlier in the same script.
    ///
    /// # Errors
    ///
    /// A syntax/runtime/limit error, an `abort`, or a returned value that is
    /// not a map or unit.
    pub fn run_event(
        &self,
        script: &str,
        fields: &HashMap<String, Value>,
    ) -> Result<EventOutcome, ScriptError> {
        let state = Arc::new(Mutex::new(RunState::with_document(fields)));
        let mut engine = self.base_engine(&state);
        register_document_functions(&mut engine, &state);

        let mut scope = Scope::new();
        scope.push("doc", fields_to_map(fields));
        let result = self.evaluate(&engine, &mut scope, script)?;

        let mut changed = HashMap::new();
        // Direct mutations of `doc`.
        let final_doc = scope.get_value::<Map>("doc").unwrap_or_default();
        for (field, value) in &final_doc {
            let value = dynamic_to_value(value)?;
            if state_original(&state, field) != Some(value.clone()) {
                changed.insert(field.to_string(), value);
            }
        }
        // `set_value(...)`, plus fields the script removed from `doc`.
        {
            let state = lock(&state);
            for (field, value) in &state.values {
                if state.original.get(field) != Some(value) {
                    changed.insert(field.clone(), value.clone());
                }
            }
            for field in state.original.keys() {
                // Removing the key from `doc` is a change to null, unless
                // `set_value` supplied a different value (already collected).
                if !final_doc.contains_key(field.as_str())
                    && state.values.get(field) == state.original.get(field)
                {
                    changed.insert(field.clone(), Value::Null);
                }
            }
        }
        // A map returned by the script is also a change set, which is the
        // shortest way to write "return #{ status: 'done' };".
        if let Ok(map) = result.as_map_ref() {
            for (field, value) in map.iter() {
                changed.insert(field.to_string(), dynamic_to_value(value)?);
            }
        }

        Ok(EventOutcome {
            changed_fields: changed,
            logs: lock(&state).logs.clone(),
        })
    }

    /// Run an API/value script with `params` in scope.
    ///
    /// The script returns its result expression; `log(...)` goes to the host's
    /// tracing sink and `abort(message)` fails the call. No document, database
    /// or query helper is exposed.
    ///
    /// # Errors
    ///
    /// A syntax/runtime/limit error or an `abort`.
    pub fn run_value(&self, script: &str, params: &Value) -> Result<ValueOutcome, ScriptError> {
        let state = Arc::new(Mutex::new(RunState::default()));
        let engine = self.base_engine(&state);
        let mut scope = Scope::new();
        scope.push("params", value_to_dynamic(params));
        let result = self.evaluate(&engine, &mut scope, script)?;
        Ok(ValueOutcome {
            value: dynamic_to_value(&result)?,
            logs: lock(&state).logs.clone(),
        })
    }

    /// Run a Script Report.
    ///
    /// The script sees `params`, `query(sql)`, `log(value)` and
    /// `abort(message)`. It must return either
    /// `#{ columns: [...], rows: [...] }` or an array of row maps.
    ///
    /// # Errors
    ///
    /// A syntax/runtime/limit error, an `abort`, a rejected query, or a result
    /// that cannot be read as columns and rows.
    pub fn run_report(
        &self,
        script: &str,
        params: &Value,
        sql: Arc<dyn ScriptSql>,
    ) -> Result<ScriptReport, ScriptError> {
        let state = Arc::new(Mutex::new(RunState::default()));
        let mut engine = self.base_engine(&state);
        register_query(&mut engine, sql);
        let mut scope = Scope::new();
        scope.push("params", value_to_dynamic(params));
        let result = self.evaluate(&engine, &mut scope, script)?;
        let (columns, rows) = parse_report(&result)?;
        Ok(ScriptReport {
            columns,
            rows,
            logs: lock(&state).logs.clone(),
        })
    }

    /// Build the engine every mode shares: budgets, callbacks and the symbol
    /// deny-list.
    fn base_engine(&self, state: &Arc<Mutex<RunState>>) -> Engine {
        let mut engine = Engine::new();
        let limits = &self.limits;

        engine.set_max_operations(limits.max_operations);
        engine.set_max_call_levels(limits.max_call_levels);
        engine.set_max_string_size(limits.max_string_size);
        engine.set_max_array_size(limits.max_array_size);
        engine.set_max_map_size(limits.max_map_size);
        engine.set_max_expr_depths(limits.max_expr_depth, limits.max_function_expr_depth);

        // No dynamic evaluation, no imports, no module-qualified calls. Rhai's
        // standard package has no filesystem/process function; disabling these
        // closes the remaining escape hatches (`Fn`/`call` would let a script
        // construct a call target dynamically).
        for symbol in [
            "eval",
            "import",
            "export",
            "Fn",
            "call",
            "curry",
            "this",
            "is_def_fn",
            "is_def_var",
        ] {
            engine.disable_symbol(symbol);
        }

        let logged = Arc::clone(state);
        engine.on_print(move |text| {
            lock(&logged).push_log(text.to_string());
        });
        let debugged = Arc::clone(state);
        engine.on_debug(move |text, source, _position| {
            let message = source.map_or_else(|| text.to_string(), |s| format!("{s}: {text}"));
            lock(&debugged).push_log(message);
        });

        let deadline = Instant::now();
        let budget = limits.time_limit;
        engine.on_progress(move |operations| {
            // `Instant::now()` on every operation is measurable; every 1024
            // operations still catches a long loop well inside the budget.
            if operations % 1024 == 0 && deadline.elapsed() >= budget {
                Some(Dynamic::from(TIMEOUT_MARKER))
            } else {
                None
            }
        });

        // Rhai's standard library includes a thread-blocking `sleep`, which
        // would bypass both budgets. Registering the same signatures replaces
        // it with a refusal instead of a sleep.
        engine.register_fn("sleep", |_seconds: i64| -> Result<(), Box<EvalAltResult>> {
            Err(Box::new(EvalAltResult::ErrorRuntime(
                Dynamic::from("sleep is disabled in the sandbox"),
                Position::NONE,
            )))
        });
        engine.register_fn("sleep", |_seconds: f64| -> Result<(), Box<EvalAltResult>> {
            Err(Box::new(EvalAltResult::ErrorRuntime(
                Dynamic::from("sleep is disabled in the sandbox"),
                Position::NONE,
            )))
        });

        let aborted = Arc::clone(state);
        engine.register_fn("log", move |value: Dynamic| {
            lock(&aborted).push_log(dynamic_to_text(&value));
        });
        // `abort` terminates evaluation with a token the host can recognise, so
        // an abort is not confused with a generic runtime error.
        engine.register_fn(
            "abort",
            |message: ImmutableString| -> Result<(), Box<EvalAltResult>> {
                Err(Box::new(EvalAltResult::ErrorTerminated(
                    Dynamic::from(format!("{ABORT_MARKER}{message}")),
                    Position::NONE,
                )))
            },
        );
        engine
    }

    fn evaluate(
        &self,
        engine: &Engine,
        scope: &mut Scope<'_>,
        script: &str,
    ) -> Result<Dynamic, ScriptError> {
        if script.len() > MAX_SCRIPT_BYTES {
            return Err(ScriptError::Invalid(format!(
                "script is larger than {MAX_SCRIPT_BYTES} bytes"
            )));
        }
        let ast = engine
            .compile(script)
            .map_err(|error| ScriptError::Syntax(format!("{error}")))?;
        engine
            .eval_ast_with_scope::<Dynamic>(scope, &ast)
            .map_err(|error| map_eval_error(*error, self.limits.time_limit))
    }
}

fn register_document_functions(engine: &mut Engine, state: &Arc<Mutex<RunState>>) {
    let read = Arc::clone(state);
    engine.register_fn("get_value", move |field: ImmutableString| -> Dynamic {
        lock(&read)
            .values
            .get(field.as_str())
            .map_or(Dynamic::UNIT, value_to_dynamic)
    });

    let write = Arc::clone(state);
    engine.register_fn(
        "set_value",
        move |field: ImmutableString, value: Dynamic| -> Result<(), Box<EvalAltResult>> {
            let value = dynamic_to_value(&value).map_err(|error| {
                Box::new(EvalAltResult::ErrorRuntime(
                    Dynamic::from(error.to_string()),
                    Position::NONE,
                ))
            })?;
            lock(&write).values.insert(field.to_string(), value);
            Ok(())
        },
    );
}

fn register_query(engine: &mut Engine, sql: Arc<dyn ScriptSql>) {
    engine.register_fn(
        "query",
        move |statement: ImmutableString| -> Result<Array, Box<EvalAltResult>> {
            match sql.query(statement.as_str()) {
                Ok(rows) => Ok(rows_to_array(&rows)),
                Err(ScriptError::Invalid(message)) => Err(Box::new(EvalAltResult::ErrorRuntime(
                    Dynamic::from(format!("{SQL_MARKER}{SQL_INVALID}\u{1f}{message}")),
                    Position::NONE,
                ))),
                Err(ScriptError::Sql(message)) => Err(Box::new(EvalAltResult::ErrorRuntime(
                    Dynamic::from(format!("{SQL_MARKER}{SQL_FAILURE}\u{1f}{message}")),
                    Position::NONE,
                ))),
                Err(other) => Err(Box::new(EvalAltResult::ErrorRuntime(
                    Dynamic::from(other.to_string()),
                    Position::NONE,
                ))),
            }
        },
    );
}

fn map_eval_error(error: EvalAltResult, time_limit: Duration) -> ScriptError {
    match error {
        EvalAltResult::ErrorTooManyOperations(_) => {
            ScriptError::Limit("operation budget exhausted".to_string())
        }
        EvalAltResult::ErrorStackOverflow(_) => {
            ScriptError::Limit("call depth exceeded".to_string())
        }
        EvalAltResult::ErrorDataTooLarge(what, _) => {
            ScriptError::Limit(format!("{what} exceeds the size limit"))
        }
        EvalAltResult::ErrorTerminated(token, _) => {
            let token = token
                .as_immutable_string_ref()
                .ok()
                .map_or_else(String::new, |text| text.to_string());
            let abort = token.strip_prefix(ABORT_MARKER).map(ToString::to_string);
            match abort {
                Some(message) => ScriptError::Aborted(message),
                None if token == TIMEOUT_MARKER => {
                    ScriptError::Timeout(u64::try_from(time_limit.as_millis()).unwrap_or(u64::MAX))
                }
                None => ScriptError::Aborted(token),
            }
        }
        EvalAltResult::ErrorRuntime(token, _) => {
            let message = token
                .as_immutable_string_ref()
                .ok()
                .map_or_else(|| token.to_string(), |text| text.to_string());
            if let Some((kind, detail)) = message
                .strip_prefix(SQL_MARKER)
                .and_then(|rest| rest.split_once('\u{1f}'))
            {
                return if kind == SQL_INVALID {
                    ScriptError::Invalid(detail.to_string())
                } else {
                    ScriptError::Sql(detail.to_string())
                };
            }
            ScriptError::Runtime(message)
        }
        other => ScriptError::Runtime(other.to_string()),
    }
}

fn rows_to_array(rows: &crate::sql::SqlRows) -> Array {
    rows.rows
        .iter()
        .map(|row| {
            let map: Map = rows
                .row_map(row)
                .into_iter()
                .map(|(column, value)| (column.into(), value_to_dynamic(&value)))
                .collect();
            Dynamic::from_map(map)
        })
        .collect()
}

fn fields_to_map(fields: &HashMap<String, Value>) -> Map {
    fields
        .iter()
        .map(|(field, value)| (field.as_str().into(), value_to_dynamic(value)))
        .collect()
}

fn dynamic_to_text(value: &Dynamic) -> String {
    value
        .as_immutable_string_ref()
        .map_or_else(|_| value.to_string(), |text| text.to_string())
}

fn state_original(state: &Arc<Mutex<RunState>>, field: &str) -> Option<Value> {
    lock(state).original.get(field).cloned()
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `ferris_core::Value` → `Dynamic`.
fn value_to_dynamic(value: &Value) -> Dynamic {
    rhai::serde::to_dynamic(value.to_json()).unwrap_or(Dynamic::UNIT)
}

/// `Dynamic` → `ferris_core::Value`.
fn dynamic_to_value(value: &Dynamic) -> Result<Value, ScriptError> {
    if value.is_unit() {
        return Ok(Value::Null);
    }
    rhai::serde::from_dynamic::<serde_json::Value>(value)
        .map(Value::from_json)
        .map_err(|error| {
            ScriptError::Invalid(format!(
                "script value is not representable as JSON: {error}"
            ))
        })
}

fn parse_report(value: &Dynamic) -> Result<(Vec<ScriptColumn>, Vec<Vec<Value>>), ScriptError> {
    if let Ok(map) = value.as_map_ref() {
        let columns = match map.get("columns") {
            Some(columns) => parse_columns(columns)?,
            None => Vec::new(),
        };
        let rows = map.get("rows").ok_or_else(|| {
            ScriptError::Invalid("a script report map must have `columns` and `rows`".to_string())
        })?;
        return parse_rows(rows, columns);
    }

    if let Ok(rows) = value.as_array_ref() {
        return parse_rows(&Dynamic::from_array(rows.clone()), Vec::new());
    }

    Err(ScriptError::Invalid(
        "a script report must return `#{ columns: [...], rows: [...] }` or an array of rows"
            .to_string(),
    ))
}

fn parse_columns(value: &Dynamic) -> Result<Vec<ScriptColumn>, ScriptError> {
    let items = value
        .as_array_ref()
        .map_err(|_| ScriptError::Invalid("`columns` must be an array".to_string()))?;
    items
        .iter()
        .map(|item| {
            if let Ok(name) = item.as_immutable_string_ref() {
                return Ok(ScriptColumn::new(name.as_str(), name.as_str(), "Data"));
            }
            let map = item.as_map_ref().map_err(|_| {
                ScriptError::Invalid(
                    "each column must be a string or a map with `fieldname`".to_string(),
                )
            })?;
            let fieldname = map
                .get("fieldname")
                .and_then(|value| value.as_immutable_string_ref().ok())
                .map(|text| text.to_string())
                .filter(|name| !name.trim().is_empty())
                .ok_or_else(|| {
                    ScriptError::Invalid("a column map needs a non-empty `fieldname`".to_string())
                })?;
            let label = map
                .get("label")
                .and_then(|value| value.as_immutable_string_ref().ok())
                .map_or_else(|| fieldname.clone(), |text| text.to_string());
            let fieldtype = map
                .get("fieldtype")
                .and_then(|value| value.as_immutable_string_ref().ok())
                .map_or_else(|| "Data".to_string(), |text| text.to_string());
            Ok(ScriptColumn::new(fieldname, label, fieldtype))
        })
        .collect()
}

fn parse_rows(
    value: &Dynamic,
    mut columns: Vec<ScriptColumn>,
) -> Result<(Vec<ScriptColumn>, Vec<Vec<Value>>), ScriptError> {
    let items = value
        .as_array_ref()
        .map_err(|_| ScriptError::Invalid("`rows` must be an array".to_string()))?;

    // An array of maps (or rows of maps) can name its columns itself.
    if columns.is_empty()
        && let Some(Ok(first)) = items.first().map(Dynamic::as_map_ref)
    {
        columns = first
            .keys()
            .map(|key| ScriptColumn::new(key.as_str(), key.as_str(), "Data"))
            .collect();
    }

    let mut rows = Vec::with_capacity(items.len());
    for item in items.iter() {
        let row = if let Ok(values) = item.as_array_ref() {
            if values.len() > columns.len() {
                return Err(ScriptError::Invalid(format!(
                    "a row has {} values but only {} columns are declared",
                    values.len(),
                    columns.len()
                )));
            }
            let mut row = values
                .iter()
                .map(dynamic_to_value)
                .collect::<Result<Vec<_>, _>>()?;
            row.resize(columns.len(), Value::Null);
            row
        } else if let Ok(map) = item.as_map_ref() {
            columns
                .iter()
                .map(|column| {
                    map.get(column.fieldname.as_str())
                        .map_or(Ok(Value::Null), dynamic_to_value)
                })
                .collect::<Result<Vec<_>, _>>()?
        } else {
            return Err(ScriptError::Invalid(
                "each row must be an array or a map".to_string(),
            ));
        };
        rows.push(row);
    }
    Ok((columns, rows))
}
