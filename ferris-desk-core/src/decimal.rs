//! Exact decimal text for `Currency` and `Percent`.
//!
//! The Desk never turns money into an `f64`: the engine stores and returns a
//! canonical decimal **string**, the field keeps that string as its editable
//! text, and this module is the small, dependency-free arithmetic the pure core
//! needs around it — parse, canonicalize, render with the declared scale and
//! compare. There is no rounding on the way to the wire: the server validates
//! the field's scale and is the authority on what may be stored.

use std::cmp::Ordering;

/// A decimal split into its sign, integer digits and fraction digits.
///
/// Both digit strings are normalized: the integer part has no leading zeros
/// (`0` for zero) and the fraction has no trailing zeros, so `100.00` and
/// `100` are the same value. This is the internal shape the public helpers work
/// on; it is not a numeric type (there is no arithmetic beyond display
/// rounding and comparison).
#[derive(Debug, Clone, PartialEq, Eq)]
struct DecimalParts {
    negative: bool,
    integer: String,
    fraction: String,
}

impl DecimalParts {
    fn is_zero(&self) -> bool {
        self.integer == "0" && self.fraction.chars().all(|digit| digit == '0')
    }

    fn sign(&self) -> bool {
        self.negative && !self.is_zero()
    }
}

/// Parse decimal text with an optional sign and an optional exponent.
///
/// Accepts the spellings a form, metadata or a JSON number can produce
/// (`100`, `100.00`, `-0.1`, `1e-7`). Rejects anything else; an exponent is
/// bounded so a hostile text cannot allocate an arbitrary number of zeros.
fn parse(text: &str) -> Option<DecimalParts> {
    const MAX_EXPONENT: i32 = 1_000;

    let mut text = text.trim();
    if text.is_empty() {
        return None;
    }
    let negative = match text.as_bytes().first()? {
        b'-' => {
            text = &text[1..];
            true
        }
        b'+' => {
            text = &text[1..];
            false
        }
        _ => false,
    };
    if text.is_empty() {
        return None;
    }

    let (mantissa, exponent) = match text.find(['e', 'E']) {
        Some(index) => {
            let exponent = text[index + 1..].parse::<i32>().ok()?;
            if exponent.abs() > MAX_EXPONENT {
                return None;
            }
            (&text[..index], exponent)
        }
        None => (text, 0),
    };

    let (integer, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if (integer.is_empty() && fraction.is_empty()) || mantissa.matches('.').count() > 1 {
        return None;
    }
    if !integer.chars().all(|c| c.is_ascii_digit()) || !fraction.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }

    // Shift the decimal point by the exponent over the combined digit string.
    let mut digits = format!("{integer}{fraction}");
    if digits.is_empty() {
        return None;
    }
    let point = i32::try_from(integer.len()).ok()? + exponent;
    let (integer, fraction) = if point <= 0 {
        let zeros = usize::try_from(-point).ok()?;
        ("0".to_string(), format!("{}{digits}", "0".repeat(zeros)))
    } else {
        let point = usize::try_from(point).ok()?;
        if point >= digits.len() {
            digits.push_str(&"0".repeat(point - digits.len()));
            (digits, String::new())
        } else {
            (digits[..point].to_string(), digits[point..].to_string())
        }
    };

    let integer = integer.trim_start_matches('0');
    let integer = if integer.is_empty() {
        "0".to_string()
    } else {
        integer.to_string()
    };
    let fraction = fraction.trim_end_matches('0').to_string();
    let parts = DecimalParts {
        negative,
        integer,
        fraction,
    };
    Some(parts)
}

/// The canonical spelling of a decimal: plain notation, no exponent and no
/// insignificant trailing zeros. `0.10` becomes `0.1`, `100.00` becomes `100`.
///
/// This is the wire and storage spelling: the declared display scale belongs to
/// the field metadata and is applied by [`format_with_scale`], never stored.
#[must_use]
pub fn canonical(text: &str) -> Option<String> {
    let parts = parse(text)?;
    Some(render(&parts, &parts.fraction))
}

/// Render a decimal with exactly `scale` fractional digits (the field's
/// declared `precision`), rounding half away from zero when the stored value
/// carries more digits. This is a display rule; the server still validates the
/// scale and refuses to store an over-precise value.
///
/// `None` means the text is not a decimal; the caller keeps the raw text rather
/// than inventing a value.
#[must_use]
pub fn format_with_scale(text: &str, scale: u8) -> Option<String> {
    let parts = parse(text)?;
    let scale = usize::from(scale);
    let mut fraction: Vec<char> = parts.fraction.chars().collect();
    let mut integer = parts.integer.clone();

    // Compare the requested scale with the value's own scale.
    match fraction.len().cmp(&scale) {
        Ordering::Equal => {}
        Ordering::Less => fraction.resize(scale, '0'),
        Ordering::Greater => {
            let round_up = fraction[scale] >= '5';
            fraction.truncate(scale);
            if round_up {
                let digits = format!("{integer}{}", fraction.iter().collect::<String>());
                let rounded = increment(&digits);
                // The last `scale` characters are the fraction. A carry may
                // have grown the number (`9.99` → `10.00`), and it simply
                // becomes another integer digit.
                let split = rounded.len().saturating_sub(scale);
                integer = rounded[..split].to_string();
                fraction = rounded[split..].chars().collect();
            }
        }
    }

    let rendered = DecimalParts {
        negative: parts.negative,
        integer,
        fraction: fraction.iter().collect(),
    };
    Some(render(&rendered, &rendered.fraction))
}

/// Compare two decimal spellings exactly (`9 < 10`, `0.10 == 0.1`).
///
/// Returns `None` when either side is not a decimal, so a caller never compares
/// text and a number as if they were the same domain.
#[must_use]
pub fn compare(left: &str, right: &str) -> Option<Ordering> {
    let left = parse(left)?;
    let right = parse(right)?;
    if left.is_zero() && right.is_zero() {
        return Some(Ordering::Equal);
    }
    if left.sign() != right.sign() {
        return Some(if left.sign() {
            Ordering::Less
        } else {
            Ordering::Greater
        });
    }
    let mut ordering = compare_abs(&left, &right);
    if left.sign() {
        ordering = ordering.reverse();
    }
    Some(ordering)
}

fn compare_abs(left: &DecimalParts, right: &DecimalParts) -> Ordering {
    left.integer
        .len()
        .cmp(&right.integer.len())
        .then_with(|| left.integer.cmp(&right.integer))
        .then_with(|| {
            let width = left.fraction.len().max(right.fraction.len());
            left.fraction
                .chars()
                .chain(std::iter::repeat('0'))
                .take(width)
                .cmp(
                    right
                        .fraction
                        .chars()
                        .chain(std::iter::repeat('0'))
                        .take(width),
                )
        })
}

/// Increment a non-negative integer given as digits, preserving width unless
/// the carry grows it (`999` → `1000`).
fn increment(digits: &str) -> String {
    let mut out: Vec<char> = digits.chars().collect();
    for index in (0..out.len()).rev() {
        if out[index] == '9' {
            out[index] = '0';
        } else {
            out[index] = char::from(u8::try_from(out[index]).unwrap_or(b'0') + 1);
            return out.into_iter().collect();
        }
    }
    let mut grown = String::with_capacity(out.len() + 1);
    grown.push('1');
    grown.extend(out);
    grown
}

fn render(parts: &DecimalParts, fraction: &str) -> String {
    let mut out =
        String::with_capacity(parts.integer.len() + fraction.len() + usize::from(parts.sign()) + 1);
    if parts.sign() {
        out.push('-');
    }
    out.push_str(&parts.integer);
    if !fraction.is_empty() {
        out.push('.');
        out.push_str(fraction);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_drops_insignificant_zeros_and_exponents() {
        for (raw, expected) in [
            ("100.00", "100"),
            ("0.10", "0.1"),
            ("+0.10", "0.1"),
            ("-0.00", "0"),
            ("007", "7"),
            ("1e-7", "0.0000001"),
            ("1.20e2", "120"),
            ("1.234e-2", "0.01234"),
        ] {
            assert_eq!(canonical(raw).as_deref(), Some(expected), "{raw}");
        }
        for raw in ["", ".", "-", "1.2.3", "abc", "1e", "1e99999"] {
            assert_eq!(canonical(raw), None, "{raw}");
        }
    }

    #[test]
    fn display_keeps_the_declared_scale() {
        assert_eq!(format_with_scale("100", 2).as_deref(), Some("100.00"));
        assert_eq!(format_with_scale("100.00", 2).as_deref(), Some("100.00"));
        assert_eq!(format_with_scale("0.1", 2).as_deref(), Some("0.10"));
        assert_eq!(format_with_scale("0.10", 2).as_deref(), Some("0.10"));
        assert_eq!(format_with_scale("2.5", 0).as_deref(), Some("3"));
        assert_eq!(format_with_scale("0.105", 2).as_deref(), Some("0.11"));
        assert_eq!(format_with_scale("0.104", 2).as_deref(), Some("0.10"));
        assert_eq!(format_with_scale("-0.005", 2).as_deref(), Some("-0.01"));
        assert_eq!(format_with_scale("-0.004", 2).as_deref(), Some("0.00"));
        assert_eq!(format_with_scale("9.99", 2).as_deref(), Some("9.99"));
        assert_eq!(format_with_scale("9.999", 2).as_deref(), Some("10.00"));
        assert_eq!(format_with_scale("not-a-number", 2), None);
    }

    #[test]
    fn comparison_is_exact_across_scales() {
        assert_eq!(compare("0.10", "0.1"), Some(Ordering::Equal));
        assert_eq!(compare("9", "10"), Some(Ordering::Less));
        assert_eq!(compare("10.00", "9.999"), Some(Ordering::Greater));
        assert_eq!(compare("-0.1", "0"), Some(Ordering::Less));
        assert_eq!(compare("-2", "-10"), Some(Ordering::Greater));
        assert_eq!(compare("-0.0", "0.00"), Some(Ordering::Equal));
        assert_eq!(compare("abc", "1"), None);
    }
}
