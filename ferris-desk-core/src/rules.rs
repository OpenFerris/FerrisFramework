//! Metadata rules: `depends_on`, `read_only_depends_on`, `mandatory_depends_on`.
//!
//! A condition comes from a `DocType` or an app's widget descriptor and is
//! evaluated in the browser, so handing it to a JavaScript engine would turn
//! every metadata author into code execution. This module implements a
//! deliberately small, side-effect-free subset instead:
//!
//! - field references (`status`, or `doc.status` for Frappe-style expressions);
//! - string (`'open'`, `"open"`), number and `true`/`false`/`null` literals;
//! - `==`, `!=`, `>`, `<`, `>=`, `<=`, `&&`, `||`, `!` and parentheses;
//! - an optional `eval:` prefix.
//!
//! Arithmetic, function calls and property access beyond the `doc.` prefix are
//! not part of the language. A malformed expression **shows** the field
//! (fail-open): a typo in metadata must not silently hide a parameter the user
//! needs in order to save the form. The parser therefore returns an error and
//! [`evaluate`] maps it to `true`.
//!
//! This is the same language and the same fail-open policy `ferris-web` shipped;
//! the only change is that the field model is plain data instead of signals.

use std::cmp::Ordering;

use crate::model::FieldState;

/// A resolved operand: a field's current value or an expression literal.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    /// Text or a value that is not a check box (numbers arrive as text).
    Text(String),
    /// A `Check` field's boolean state.
    Bool(bool),
    /// A numeric literal.
    Number(f64),
}

impl Value {
    /// JS-like truthiness with the one convention the framework already uses
    /// for stored values: `"0"` and `"false"` are false, not just the empty
    /// string.
    #[must_use]
    pub fn truthy(&self) -> bool {
        match self {
            Self::Text(text) => {
                let text = text.trim();
                !text.is_empty() && text != "0" && !text.eq_ignore_ascii_case("false")
            }
            Self::Bool(value) => *value,
            Self::Number(number) => *number != 0.0,
        }
    }

    /// The value in the shape a string comparison expects. A check box has no
    /// text of its own; it compares as the `"1"`/`"0"` it is stored as.
    fn as_text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Bool(true) => "1".to_string(),
            Self::Bool(false) => "0".to_string(),
            Self::Number(number) => number.to_string(),
        }
    }

    fn as_number(&self) -> Option<f64> {
        match self {
            Self::Text(text) => text.trim().parse::<f64>().ok(),
            Self::Bool(value) => Some(if *value { 1.0 } else { 0.0 }),
            Self::Number(number) => Some(*number),
        }
    }
}

/// The current value of one field.
#[must_use]
pub fn field_value(field: &FieldState) -> Value {
    field.rule_value()
}

/// Evaluate `expression` against `fields`.
///
/// An empty expression means "always visible". A syntax error or an unknown
/// token also means visible; an unknown *field* resolves to the empty string,
/// which is falsy, the same way an undefined value behaves in JavaScript.
#[must_use]
pub fn evaluate_fields(expression: &str, fields: &[FieldState]) -> bool {
    evaluate(expression, &|name| {
        fields
            .iter()
            .find(|candidate| candidate.fieldname == name)
            .map(field_value)
    })
}

/// Whether `field` is visible in the form that holds `fields`.
///
/// The single visibility rule: the renderer and validation both ask this, so a
/// field hidden by its condition is neither drawn nor able to block the save
/// with a "required" error.
#[must_use]
pub fn is_visible(fields: &[FieldState], field: &FieldState) -> bool {
    field
        .depends_on
        .as_deref()
        .is_none_or(|expression| evaluate_fields(expression, fields))
}

/// Whether `field` is read-only right now.
///
/// `read_only` is the declared flag; `read_only_depends_on` can only make a
/// field **more** restricted, never less: a field the metadata locked cannot be
/// unlocked by an expression. That direction is deliberate — the server enforces
/// the same rule, and a client-side expression must not contradict it.
#[must_use]
pub fn is_read_only(fields: &[FieldState], field: &FieldState) -> bool {
    field.read_only
        || field
            .read_only_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

/// Whether `field` is required right now.
///
/// `reqd` is the declared flag; `mandatory_depends_on` can add the requirement
/// but never remove it, for the same reason as [`is_read_only`]: the server's
/// validation is the authority and the client must not claim less than it.
#[must_use]
pub fn is_mandatory(fields: &[FieldState], field: &FieldState) -> bool {
    field.reqd
        || field
            .mandatory_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

/// Whether a section/field starts collapsed.
///
/// Convention: the expression is read as **"true means collapsed"**, matching
/// the `*_depends_on` family (`read_only_depends_on` true → read-only). It is
/// only meaningful on a `Section Break`; on any other field it is ignored.
/// Confirm the direction with the `DocType` builder's wording before relying on
/// it — it is the one rule of the three whose semantics were never implemented,
/// so there is no shipped behaviour to preserve.
#[must_use]
pub fn is_collapsed(fields: &[FieldState], field: &FieldState) -> bool {
    field.fieldtype == "Section Break"
        && field
            .collapsible_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

/// Evaluate a `depends_on` expression against `lookup`.
#[must_use]
pub fn evaluate(expression: &str, lookup: &dyn Fn(&str) -> Option<Value>) -> bool {
    let expression = expression.trim();
    let expression = expression
        .strip_prefix("eval:")
        .map_or(expression, str::trim);
    if expression.is_empty() {
        return true;
    }
    let Ok(tokens) = tokenize(expression) else {
        return true;
    };
    match Parser::new(&tokens).parse(lookup) {
        Ok(value) => value.truthy(),
        Err(()) => true,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Ident(String),
    Text(String),
    Number(f64),
    True,
    False,
    Null,
    Eq,
    Ne,
    Ge,
    Le,
    Gt,
    Lt,
    And,
    Or,
    Not,
    LParen,
    RParen,
}

/// Split an expression into tokens, or `Err` on a character the language does
/// not define.
#[allow(clippy::too_many_lines)] // One branch per token kind; splitting hides the grammar.
fn tokenize(input: &str) -> Result<Vec<Token>, ()> {
    let chars: Vec<char> = input.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let current = chars[i];
        if current.is_whitespace() {
            i += 1;
            continue;
        }
        if i + 1 < chars.len() {
            let pair = (current, chars[i + 1]);
            let two_char = match pair {
                ('=', '=') => Some(Token::Eq),
                ('!', '=') => Some(Token::Ne),
                ('>', '=') => Some(Token::Ge),
                ('<', '=') => Some(Token::Le),
                ('&', '&') => Some(Token::And),
                ('|', '|') => Some(Token::Or),
                _ => None,
            };
            if let Some(token) = two_char {
                tokens.push(token);
                i += 2;
                continue;
            }
        }
        match current {
            '>' => {
                tokens.push(Token::Gt);
                i += 1;
            }
            '<' => {
                tokens.push(Token::Lt);
                i += 1;
            }
            '!' => {
                tokens.push(Token::Not);
                i += 1;
            }
            '(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            '\'' | '"' => {
                let quote = current;
                i += 1;
                let mut text = String::new();
                let mut closed = false;
                while i < chars.len() {
                    let character = chars[i];
                    if character == '\\' {
                        i += 1;
                        if i < chars.len() {
                            text.push(chars[i]);
                            i += 1;
                        } else {
                            return Err(());
                        }
                    } else if character == quote {
                        i += 1;
                        closed = true;
                        break;
                    } else {
                        text.push(character);
                        i += 1;
                    }
                }
                if !closed {
                    return Err(());
                }
                tokens.push(Token::Text(text));
            }
            character
                if character.is_ascii_digit()
                    || (character == '.'
                        && i + 1 < chars.len()
                        && chars[i + 1].is_ascii_digit()) =>
            {
                let start = i;
                let mut seen_dot = false;
                while i < chars.len() {
                    let character = chars[i];
                    if character.is_ascii_digit() {
                        i += 1;
                    } else if character == '.' && !seen_dot {
                        seen_dot = true;
                        i += 1;
                    } else {
                        break;
                    }
                }
                let raw: String = chars[start..i].iter().collect();
                tokens.push(Token::Number(raw.parse::<f64>().map_err(|_| ())?));
            }
            character if character.is_ascii_alphabetic() || character == '_' => {
                let start = i;
                i += 1;
                while i < chars.len() {
                    let character = chars[i];
                    if character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '.') {
                        i += 1;
                    } else {
                        break;
                    }
                }
                let word: String = chars[start..i].iter().collect();
                tokens.push(match word.as_str() {
                    "true" => Token::True,
                    "false" => Token::False,
                    "null" => Token::Null,
                    _ => Token::Ident(word),
                });
            }
            _ => return Err(()),
        }
    }
    Ok(tokens)
}

struct Parser<'a> {
    tokens: &'a [Token],
    position: usize,
}

impl<'a> Parser<'a> {
    const fn new(tokens: &'a [Token]) -> Self {
        Self {
            tokens,
            position: 0,
        }
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.position)
    }

    fn advance(&mut self) -> Option<&Token> {
        let token = self.tokens.get(self.position);
        if token.is_some() {
            self.position += 1;
        }
        token
    }

    fn eat(&mut self, token: &Token) -> bool {
        if self.peek() == Some(token) {
            self.position += 1;
            true
        } else {
            false
        }
    }

    fn parse(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        let value = self.parse_or(lookup)?;
        if self.position == self.tokens.len() {
            Ok(value)
        } else {
            Err(())
        }
    }

    fn parse_or(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        let mut left = self.parse_and(lookup)?;
        while self.eat(&Token::Or) {
            let right = self.parse_and(lookup)?;
            left = Value::Bool(left.truthy() || right.truthy());
        }
        Ok(left)
    }

    fn parse_and(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        let mut left = self.parse_equality(lookup)?;
        while self.eat(&Token::And) {
            let right = self.parse_equality(lookup)?;
            left = Value::Bool(left.truthy() && right.truthy());
        }
        Ok(left)
    }

    fn parse_equality(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        let mut left = self.parse_comparison(lookup)?;
        loop {
            if self.eat(&Token::Eq) {
                let right = self.parse_comparison(lookup)?;
                left = Value::Bool(equal(&left, &right));
            } else if self.eat(&Token::Ne) {
                let right = self.parse_comparison(lookup)?;
                left = Value::Bool(!equal(&left, &right));
            } else {
                return Ok(left);
            }
        }
    }

    fn parse_comparison(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        let mut left = self.parse_unary(lookup)?;
        loop {
            let operator = match self.peek() {
                Some(Token::Gt) => Token::Gt,
                Some(Token::Lt) => Token::Lt,
                Some(Token::Ge) => Token::Ge,
                Some(Token::Le) => Token::Le,
                _ => return Ok(left),
            };
            self.position += 1;
            let right = self.parse_unary(lookup)?;
            let ordering = compare(&left, &right);
            left = Value::Bool(matches!(
                (operator, ordering),
                (Token::Gt, Some(Ordering::Greater))
                    | (Token::Lt, Some(Ordering::Less))
                    | (Token::Ge, Some(Ordering::Greater | Ordering::Equal))
                    | (Token::Le, Some(Ordering::Less | Ordering::Equal))
            ));
        }
    }

    fn parse_unary(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        if self.eat(&Token::Not) {
            let value = self.parse_unary(lookup)?;
            return Ok(Value::Bool(!value.truthy()));
        }
        self.parse_primary(lookup)
    }

    fn parse_primary(&mut self, lookup: &dyn Fn(&str) -> Option<Value>) -> Result<Value, ()> {
        match self.advance() {
            Some(Token::LParen) => {
                let value = self.parse_or(lookup)?;
                if !self.eat(&Token::RParen) {
                    return Err(());
                }
                Ok(value)
            }
            Some(Token::Text(text)) => Ok(Value::Text(text.clone())),
            Some(Token::Number(number)) => Ok(Value::Number(*number)),
            Some(Token::True) => Ok(Value::Bool(true)),
            Some(Token::False) => Ok(Value::Bool(false)),
            Some(Token::Null) => Ok(Value::Text(String::new())),
            Some(Token::Ident(name)) => {
                let name = name.strip_prefix("doc.").unwrap_or(name);
                Ok(lookup(name).unwrap_or_else(|| Value::Text(String::new())))
            }
            _ => Err(()),
        }
    }
}

fn equal(left: &Value, right: &Value) -> bool {
    match (left.as_number(), right.as_number()) {
        (Some(left), Some(right)) => (left - right).abs() < f64::EPSILON,
        _ => left.as_text() == right.as_text(),
    }
}

fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    match (left.as_number(), right.as_number()) {
        (Some(left), Some(right)) => left.partial_cmp(&right),
        _ => Some(left.as_text().cmp(&right.as_text())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::FieldValue;

    fn field(name: &str, value: &str) -> FieldState {
        FieldState {
            fieldname: name.to_string(),
            fieldtype: "Data".to_string(),
            value: FieldValue::text(value),
            ..FieldState::default()
        }
    }

    fn eval(expression: &str, fields: &[(&str, &str)]) -> bool {
        let owned: Vec<FieldState> = fields
            .iter()
            .map(|(name, value)| field(name, value))
            .collect();
        evaluate_fields(expression, &owned)
    }

    #[test]
    fn empty_expression_is_always_visible() {
        assert!(eval("", &[]));
        assert!(eval("   ", &[]));
        assert!(eval("eval:", &[]));
    }

    #[test]
    fn compares_strings_like_frappe_expressions() {
        let fields = [("status", "Open")];
        assert!(eval("doc.status == 'Open'", &fields));
        assert!(eval("eval:doc.status == \"Open\"", &fields));
        assert!(!eval("doc.status == 'Closed'", &fields));
        assert!(eval("doc.status != 'Closed'", &fields));
        assert!(eval("status", &fields));
    }

    #[test]
    fn checks_are_truthy_and_compare_as_stored() {
        let checkbox = |checked| FieldState {
            fieldname: "enabled".to_string(),
            fieldtype: "Check".to_string(),
            value: FieldValue::check(checked),
            ..FieldState::default()
        };
        assert!(evaluate_fields("enabled", &[checkbox(true)]));
        assert!(!evaluate_fields("enabled", &[checkbox(false)]));
        assert!(evaluate_fields("enabled == true", &[checkbox(true)]));
        assert!(evaluate_fields("enabled == '1'", &[checkbox(true)]));
        assert!(evaluate_fields("!enabled", &[checkbox(false)]));
    }

    #[test]
    fn numbers_compare_numerically_not_lexicographically() {
        let fields = [("count", "10")];
        assert!(eval("doc.count > 3", &fields));
        assert!(eval("doc.count >= 10", &fields));
        assert!(!eval("doc.count < 9", &fields));
        assert!(eval("doc.count == 10.0", &fields));
    }

    #[test]
    fn boolean_operators_and_parentheses_compose() {
        let fields = [("a", "1"), ("b", ""), ("c", "yes")];
        assert!(eval("a && c", &fields));
        assert!(!eval("a && b", &fields));
        assert!(eval("a || b", &fields));
        assert!(eval("(a || b) && c", &fields));
        assert!(!eval("!(a && c)", &fields));
        assert!(eval("a && !b", &fields));
    }

    #[test]
    fn widget_parameter_names_may_contain_hyphens() {
        let fields = [("page-size", "25")];
        assert!(eval("page-size >= 10", &fields));
        assert!(!eval("page-size == 10", &fields));
    }

    #[test]
    fn unknown_fields_are_falsy_and_malformed_expressions_fail_open() {
        assert!(!eval("doc.missing", &[]));
        assert!(eval("!doc.missing", &[]));
        // Fail-open: a typo must not hide the control.
        assert!(eval("doc.count ==", &[("count", "10")]));
        assert!(eval("doc.count &&& 1", &[("count", "10")]));
        assert!(eval("doc.count == 'unterminated", &[("count", "10")]));
    }

    #[test]
    fn visibility_is_the_declared_expression() {
        let mut status = field("status", "Open");
        let mut hidden = field("note", "x");
        hidden.depends_on = Some("doc.status == 'Closed'".to_string());
        assert!(!is_visible(std::slice::from_ref(&hidden), &hidden));
        status.value = FieldValue::text("Closed");
        assert!(is_visible(&[status, hidden.clone()], &hidden));
    }

    #[test]
    fn read_only_can_only_add_restriction() {
        let fields = vec![field("locked", "1")];
        let mut editable = field("total", "10");
        editable.read_only_depends_on = Some("doc.locked".to_string());
        assert!(is_read_only(&fields, &editable));

        let mut locked = field("total", "10");
        locked.read_only = true;
        locked.read_only_depends_on = Some("doc.locked == '0'".to_string());
        assert!(is_read_only(&fields, &locked));
    }

    #[test]
    fn mandatory_can_only_add_requirement() {
        let fields = vec![field("kind", "invoice")];
        let mut amount = field("amount", "");
        amount.mandatory_depends_on = Some("doc.kind == 'invoice'".to_string());
        assert!(is_mandatory(&fields, &amount));
        assert!(!is_mandatory(&[], &amount));
    }

    #[test]
    fn collapsible_only_applies_to_sections() {
        let fields = vec![field("compact", "1")];
        let mut section = field("details", "");
        section.fieldtype = "Section Break".to_string();
        section.collapsible_depends_on = Some("doc.compact".to_string());
        assert!(is_collapsed(&fields, &section));

        let mut not_a_section = section;
        not_a_section.fieldtype = "Data".to_string();
        assert!(!is_collapsed(&fields, &not_a_section));
    }
}
