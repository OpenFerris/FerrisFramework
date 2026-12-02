//! The `platform::log` boundary: validation plus one `tracing` event.
//!
//! The guest owns the text and the host owns the destination. Keeping the
//! checks here means the bridge, the real host and the null host cannot drift
//! about what a log call accepts: the levels are the four the WIT documents,
//! the message is non-empty and bounded, and the app name is always added by
//! the host rather than trusted to the message.

/// The only accepted levels, exactly as the WIT spells them.
pub const LEVELS: [&str; 4] = ["debug", "info", "warn", "error"];

/// Longest accepted message, in bytes.
///
/// A log line is diagnostic, not a payload: a guest with more to say emits
/// several lines (or writes a file in its world). Refusing the oversized call
/// keeps one guest from flooding the host log with a single multi-megabyte
/// event, and the error tells the guest the limit instead of truncating.
pub const MAX_MESSAGE_BYTES: usize = 8 * 1024;

/// Validate a `platform::log` call.
///
/// # Errors
///
/// A `validation-failed` error for an unknown level, an empty or
/// whitespace-only message, or a message above [`MAX_MESSAGE_BYTES`].
pub fn validate(level: &str, message: &str) -> anyhow::Result<()> {
    if !LEVELS.contains(&level) {
        return Err(invalid(format!(
            "unknown log level `{level}` (use debug, info, warn or error)"
        )));
    }
    if message.trim().is_empty() {
        return Err(invalid("log message is empty"));
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(invalid(format!(
            "log message is {} bytes; the limit is {MAX_MESSAGE_BYTES} bytes",
            message.len()
        )));
    }
    Ok(())
}

/// Validate and emit one guest log line tagged with `app`.
///
/// # Errors
///
/// Same as [`validate`].
pub fn write(app: &str, level: &str, message: &str) -> anyhow::Result<()> {
    validate(level, message)?;
    match level {
        "debug" => tracing::debug!(app = app, message = message),
        "info" => tracing::info!(app = app, message = message),
        "warn" => tracing::warn!(app = app, message = message),
        "error" => tracing::error!(app = app, message = message),
        // `validate` rejected everything else; this arm is unreachable by
        // construction but keeps the match exhaustive without a panic.
        _ => return Err(invalid(format!("unknown log level `{level}`"))),
    }
    Ok(())
}

/// The typed validation failure the guest receives.
fn invalid(message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(ferris_core::Error::Validation(
        ferris_core::ValidationError::Invalid(message.into()),
    ))
}

/// Whether a value is one of [`LEVELS`].
#[must_use]
pub fn is_level(value: &str) -> bool {
    LEVELS.contains(&value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tracing::field::{Field, Visit};
    use tracing::span::{Attributes, Id, Record};
    use tracing::{Event, Metadata, Subscriber};

    /// Collect every emitted event's `app`, `message` and level.
    #[derive(Clone, Default)]
    #[allow(clippy::type_complexity)] // one flat triple per captured event
    struct Capture {
        events: Arc<Mutex<Vec<(String, Option<String>, Option<String>)>>>,
    }

    impl Subscriber for Capture {
        fn enabled(&self, _: &Metadata<'_>) -> bool {
            true
        }

        fn new_span(&self, _: &Attributes<'_>) -> Id {
            Id::from_u64(1)
        }

        fn record(&self, _: &Id, _: &Record<'_>) {}

        fn record_follows_from(&self, _: &Id, _: &Id) {}

        fn event(&self, event: &Event<'_>) {
            let mut visit = Fields::default();
            event.record(&mut visit);
            self.events.lock().expect("capture lock").push((
                event.metadata().level().to_string(),
                visit.app,
                visit.message,
            ));
        }

        fn enter(&self, _: &Id) {}

        fn exit(&self, _: &Id) {}
    }

    #[derive(Default)]
    struct Fields {
        app: Option<String>,
        message: Option<String>,
    }

    impl Visit for Fields {
        fn record_str(&mut self, field: &Field, value: &str) {
            match field.name() {
                "app" => self.app = Some(value.to_string()),
                "message" => self.message = Some(value.to_string()),
                _ => {}
            }
        }

        fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
            match field.name() {
                "app" => self.app = Some(format!("{value:?}")),
                "message" => self.message = Some(format!("{value:?}")),
                _ => {}
            }
        }
    }

    /// Every documented level is accepted and tagged with the app that logged.
    #[test]
    fn every_level_is_accepted_and_the_event_names_the_app() {
        // `write` is the shared emitter exercised by other tests too; the
        // callsite interest cache is process-wide and a concurrent emitter
        // under no subscriber would mark a level as disabled. Serialize with
        // the other emitters (`host_impl::tests::context`) and rebuild the
        // cache against this capture.
        let _scope = crate::test_scope::lock();
        let capture = Capture::default();
        tracing::subscriber::with_default(capture.clone(), || {
            // Another test may have hit the same callsites under a dispatcher
            // that filtered them out; the per-callsite interest cache is
            // process-wide, so rebuild it against this capture before emitting.
            tracing::callsite::rebuild_interest_cache();
            for level in LEVELS {
                write("sensors", level, "probe").expect("a documented level is accepted");
            }
        });
        let events = capture.events.lock().expect("capture lock");
        assert_eq!(events.len(), LEVELS.len());
        for ((logged_level, app, message), expected) in events.iter().zip(LEVELS) {
            assert_eq!(
                logged_level.to_lowercase(),
                expected,
                "the tracing level follows the guest's"
            );
            assert_eq!(app.as_deref(), Some("sensors"), "the host adds the app");
            assert_eq!(message.as_deref(), Some("probe"));
        }
    }

    /// An unknown level is refused, naming the accepted set, and emits no
    /// event.
    #[test]
    fn an_unknown_level_is_refused() {
        let capture = Capture::default();
        tracing::subscriber::with_default(capture.clone(), || {
            for bad in ["INFO", "trace", "", "error "] {
                let error = write("app", bad, "hello").expect_err("unknown level");
                assert!(error.to_string().contains("unknown log level"), "{error}");
            }
        });
        assert!(capture.events.lock().expect("capture lock").is_empty());
    }

    /// An empty or whitespace-only message is refused: a blank line has no
    /// diagnostic value and would let a guest spam the log with separators.
    #[test]
    fn an_empty_message_is_refused() {
        for empty in ["", " ", "\n\t"] {
            let error = write("app", "info", empty).expect_err("empty message");
            assert!(error.to_string().contains("empty"), "{error}");
        }
    }

    /// The byte limit is enforced exactly at the boundary, and an oversized
    /// message is refused rather than truncated.
    #[test]
    fn the_message_limit_is_enforced_without_truncation() {
        let _scope = crate::test_scope::lock();
        let ok = "a".repeat(MAX_MESSAGE_BYTES);
        write("app", "info", &ok).expect("the exact limit is accepted");

        let too_long = "a".repeat(MAX_MESSAGE_BYTES + 1);
        let error = write("app", "info", &too_long).expect_err("one byte over");
        let text = error.to_string();
        assert!(text.contains("limit"), "{text}");
        assert!(
            text.contains(&MAX_MESSAGE_BYTES.to_string()),
            "the error names the limit: {text}"
        );
    }

    /// `is_level` is the small public predicate the docs and tests share.
    #[test]
    fn is_level_matches_the_documented_set() {
        for level in LEVELS {
            assert!(is_level(level));
        }
        assert!(!is_level("INFO"));
        assert!(!is_level("trace"));
    }
}
