//! Per-export epoch budgets.
//!
//! A wasm guest is interrupted by the engine's epoch clock, not by a wall-clock
//! timer: [`RuntimeConfig`](crate::RuntimeConfig) configures the tick period and
//! each entry point arms how many ticks it may consume. One budget for every
//! export made a queued job die at the HTTP deadline (~10 s) even though the
//! job row carries `timeout = 300 s`; this module maps the **kind of call** to
//! the budget the operator configured for it.
//!
//! The budgets are configured in milliseconds because that is what an operator
//! reasons about. [`CallBudgets`] converts them to ticks once per instance,
//! rounding **up** so a budget smaller than one tick still gets one tick.

use std::time::Duration;

use crate::runtime::RuntimeConfig;

/// The kind of guest entry point, used to pick its epoch budget.
///
/// The four kinds are the ones with a different operational meaning:
///
/// * [`CallKind::Http`] — an inbound request (also a stream frame, a datagram,
///   a UI asset and a virtual provider): latency matters and the caller is
///   waiting on a response.
/// * [`CallKind::Job`] — a background job: long work is expected, and the job
///   row's own timeout narrows the operator ceiling.
/// * [`CallKind::Describe`] — the one-shot declaration of an instance: an app
///   with many `DocType`s may need more than a request, but it runs at load.
/// * [`CallKind::Lifecycle`] — `app-install`/`app-migrate`/`app-uninstall` and
///   the document-event hooks: deploy-time work, never on the request path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CallKind {
    /// Inbound HTTP request and the other request-shaped exports.
    Http,
    /// `handle-job`.
    Job,
    /// `describe`.
    Describe,
    /// Lifecycle hooks and document events.
    Lifecycle,
}

impl CallKind {
    /// The runtime config field that holds this kind's budget.
    ///
    /// Kept here, not duplicated in the config layer, so a new kind cannot
    /// silently reuse another kind's field.
    #[must_use]
    pub const fn budget_field(self) -> &'static str {
        match self {
            Self::Http => "http_call_budget_ms",
            Self::Job => "job_call_budget_ms",
            Self::Describe => "describe_budget_ms",
            Self::Lifecycle => "lifecycle_budget_ms",
        }
    }

    /// The runtime config field that holds this kind's operator ceiling.
    #[must_use]
    pub const fn cap_field(self) -> &'static str {
        match self {
            Self::Http => "max_http_call_budget_ms",
            Self::Job => "max_job_call_budget_ms",
            Self::Describe => "max_describe_budget_ms",
            Self::Lifecycle => "max_lifecycle_budget_ms",
        }
    }
}

/// One resolved deadline: the tick count armed on the store and the wall-clock
/// value it represents (for the typed error message).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EpochBudget {
    /// Ticks beyond the current epoch. Always at least one: wasmtime's default
    /// deadline of 0 means "already elapsed" and would trap immediately.
    pub ticks: u64,
    /// The wall-clock budget this tick count was derived from, in milliseconds.
    pub millis: u64,
}

/// The resolved budgets of one runtime, in ticks and milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(clippy::struct_field_names)] // one field per call kind; `_ms` is the unit
pub struct CallBudgets {
    epoch_increment_ms: u64,
    http_call_budget_ms: u64,
    job_call_budget_ms: u64,
    describe_budget_ms: u64,
    lifecycle_budget_ms: u64,
}

impl CallBudgets {
    /// Resolve the budgets of a validated [`RuntimeConfig`].
    ///
    /// [`RuntimeConfig::validate`] checks `epoch_increment_ms > 0` and every
    /// budget against its ceiling before the runtime is built, so this cannot
    /// divide by zero.
    #[must_use]
    pub const fn from_config(config: &RuntimeConfig) -> Self {
        Self {
            epoch_increment_ms: config.epoch_increment_ms,
            http_call_budget_ms: config.http_call_budget_ms,
            job_call_budget_ms: config.job_call_budget_ms,
            describe_budget_ms: config.describe_budget_ms,
            lifecycle_budget_ms: config.lifecycle_budget_ms,
        }
    }

    /// The budget for `kind`.
    #[must_use]
    pub const fn for_kind(&self, kind: CallKind) -> EpochBudget {
        let millis = match kind {
            CallKind::Http => self.http_call_budget_ms,
            CallKind::Job => self.job_call_budget_ms,
            CallKind::Describe => self.describe_budget_ms,
            CallKind::Lifecycle => self.lifecycle_budget_ms,
        };
        self.resolve(millis)
    }

    /// The budget for a job: the operator's job ceiling, narrowed by the job
    /// row's own `timeout` when it is smaller.
    ///
    /// The ceiling always wins: a `Job.timeout` of 300 s cannot buy a guest more
    /// time than `job_call_budget_ms`, and a job enqueued with a 2 s timeout is
    /// interrupted after 2 s even when the ceiling is 60 s.
    #[must_use]
    pub fn for_job(&self, job_timeout: Option<Duration>) -> EpochBudget {
        let millis = job_timeout.map_or(self.job_call_budget_ms, |timeout| {
            let requested = u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX);
            self.job_call_budget_ms.min(requested)
        });
        self.resolve(millis)
    }

    /// Convert milliseconds to ticks, rounding up and never yielding zero.
    ///
    /// `from_config` is public and `const`, so it can be called with an
    /// unvalidated `RuntimeConfig`. Treat a zero increment as one tick instead
    /// of dividing by zero; the boot path still rejects it in
    /// [`RuntimeConfig::validate`](crate::RuntimeConfig::validate).
    const fn resolve(&self, millis: u64) -> EpochBudget {
        let millis = if millis == 0 { 1 } else { millis };
        let increment = if self.epoch_increment_ms == 0 {
            1
        } else {
            self.epoch_increment_ms
        };
        let ticks = millis.div_ceil(increment);
        EpochBudget {
            // `div_ceil` is at least 1 for a non-zero dividend; the max is a
            // belt-and-braces against a future ticks calculation.
            ticks: if ticks == 0 { 1 } else { ticks },
            millis,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> RuntimeConfig {
        RuntimeConfig {
            epoch_increment_ms: 10,
            http_call_budget_ms: 100,
            job_call_budget_ms: 60_000,
            describe_budget_ms: 30_000,
            lifecycle_budget_ms: 60_000,
            ..RuntimeConfig::default()
        }
    }

    #[test]
    fn milliseconds_round_up_to_ticks() {
        let budgets = CallBudgets::from_config(&config());
        assert_eq!(budgets.for_kind(CallKind::Http).ticks, 10);
        // 1 ms at a 10 ms tick is one tick, never zero (zero means "already
        // elapsed" in wasmtime).
        assert_eq!(budgets.resolve(1).ticks, 1);
        assert_eq!(budgets.resolve(11).ticks, 2);
    }

    /// `from_config` is public and `const`; an unvalidated zero increment must
    /// not divide by zero even though the normal boot path rejects it.
    #[test]
    fn a_zero_increment_does_not_panic() {
        let budgets = CallBudgets::from_config(&RuntimeConfig {
            epoch_increment_ms: 0,
            ..config()
        });
        assert_eq!(budgets.resolve(10).ticks, 10);
    }

    #[test]
    fn each_kind_reads_its_own_budget() {
        let budgets = CallBudgets::from_config(&config());
        assert_eq!(
            budgets.for_kind(CallKind::Http),
            EpochBudget {
                ticks: 10,
                millis: 100
            }
        );
        assert_eq!(
            budgets.for_kind(CallKind::Describe),
            EpochBudget {
                ticks: 3_000,
                millis: 30_000
            }
        );
        assert_eq!(
            budgets.for_kind(CallKind::Lifecycle),
            EpochBudget {
                ticks: 6_000,
                millis: 60_000
            }
        );
    }

    #[test]
    fn a_job_timeout_narrows_but_never_widens_the_ceiling() {
        let budgets = CallBudgets::from_config(&config());
        // 300 s row timeout is clamped to the 60 s operator ceiling.
        assert_eq!(
            budgets.for_job(Some(Duration::from_secs(300))).millis,
            60_000
        );
        // A smaller row timeout wins.
        assert_eq!(budgets.for_job(Some(Duration::from_secs(2))).millis, 2_000);
        // No row timeout means the ceiling.
        assert_eq!(budgets.for_job(None).millis, 60_000);
    }
}
