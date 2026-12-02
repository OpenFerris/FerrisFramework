//! Numeric accumulation for `docstore::aggregate`.

use crate::host::DocAggregateSpec;
use ferris_core::{Value, canonical_decimal};
use rust_decimal::Decimal;

/// Running accumulator for one aggregate over one group.
///
/// Accumulation is exact (`Decimal`): a document read from the store carries
/// `Value::Decimal` for `Currency`/`Percent`, and a JSON number is parsed
/// lexically. The rendered answer is the canonical decimal string the WIT
/// contract already uses.
pub(super) struct AggregateAcc {
    /// Rows seen (the `count` value).
    count: u64,
    /// Running sum of the numeric values seen.
    sum: Decimal,
    /// How many values parsed as numbers (the `avg` divisor).
    numeric: u64,
    min: Option<Decimal>,
    max: Option<Decimal>,
}

impl AggregateAcc {
    pub(super) const fn new(_spec: &DocAggregateSpec) -> Self {
        Self {
            count: 0,
            sum: Decimal::ZERO,
            numeric: 0,
            min: None,
            max: None,
        }
    }

    /// Fold one document into this accumulator. `count` counts every row; the
    /// numeric aggregates parse `spec.field` and skip rows that are absent or
    /// non-numeric (an honest partial sum, never a fabricated zero).
    pub(super) fn observe(&mut self, spec: &DocAggregateSpec, doc: &Value) {
        self.count += 1;
        if spec.func == "count" {
            return;
        }
        let Some(value) = aggregate_number(doc.get(&spec.field)) else {
            return;
        };
        self.numeric += 1;
        self.sum += value;
        self.min = Some(self.min.map_or(value, |m| m.min(value)));
        self.max = Some(self.max.map_or(value, |m| m.max(value)));
    }

    /// Render the accumulator for `func` ("count"/"sum"/"avg"/"min"/"max").
    pub(super) fn render(&self, func: &str) -> String {
        match func {
            "count" => self.count.to_string(),
            "sum" => canonical_decimal(self.sum),
            "avg" => {
                if self.numeric == 0 {
                    String::new()
                } else {
                    canonical_decimal((self.sum / Decimal::from(self.numeric)).round_dp(9))
                }
            }
            "min" => self.min.map_or_else(String::new, canonical_decimal),
            "max" => self.max.map_or_else(String::new, canonical_decimal),
            _ => String::new(),
        }
    }
}

/// Exact view of a document field for the numeric aggregates: a `Decimal`, a
/// JSON number parsed lexically, or a numeric string.
fn aggregate_number(value: Option<&Value>) -> Option<Decimal> {
    value?.as_decimal()
}

/// Default result key for an aggregate that specified no alias.
pub(super) fn default_aggregate_alias(spec: &DocAggregateSpec) -> String {
    if spec.func == "count" {
        "count".to_string()
    } else if spec.field.is_empty() {
        spec.func.clone()
    } else {
        format!("{}_{}", spec.func, spec.field)
    }
}
