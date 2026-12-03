//! Value helpers used to build a chart from a report result.

use ferris_core::{Value, canonical_decimal};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;

use super::types::ChartAggregate;

/// Label used to group rows: strings as-is, `null` as empty, others as JSON.
pub(super) fn value_label(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        Value::Decimal(decimal) => canonical_decimal(*decimal),
        other => other.to_json().to_string(),
    }
}

/// Extract an exact decimal from a cell, accepting numeric strings.
///
/// The aggregate runs in `Decimal`; only the final chart coordinate is an
/// `f64`, because the chart contract is a plot point. A currency sum therefore
/// never accumulates binary rounding error before it is plotted.
pub(super) fn row_number(value: Option<&Value>) -> Option<Decimal> {
    value?.as_decimal()
}

pub(super) fn aggregate_values(values: &[Option<Decimal>], aggregate: ChartAggregate) -> f64 {
    let total = match aggregate {
        ChartAggregate::Count => Decimal::from(values.len()),
        ChartAggregate::Sum => values.iter().flatten().copied().sum(),
        ChartAggregate::Average => {
            let numbers: Vec<Decimal> = values.iter().flatten().copied().collect();
            if numbers.is_empty() {
                Decimal::ZERO
            } else {
                let count = Decimal::from(numbers.len());
                numbers.iter().copied().sum::<Decimal>() / count
            }
        }
        ChartAggregate::Min => values
            .iter()
            .flatten()
            .copied()
            .min()
            .unwrap_or(Decimal::ZERO),
        ChartAggregate::Max => values
            .iter()
            .flatten()
            .copied()
            .max()
            .unwrap_or(Decimal::ZERO),
    };
    total.to_f64().unwrap_or_default()
}
