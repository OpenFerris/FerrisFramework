//! The plugin → host HTTP response boundary (`ferris:framework@0.4.0`).
//!
//! [`Plugin::handle_request_as`] now returns a typed `http.response` instead
//! of a bare `String`; these helpers decide which of its headers reach the
//! wire. `ferris-server`'s router applies this policy before a guest response
//! reaches the client.

use reqwest::header::{HeaderName, HeaderValue};
use tracing::warn;

/// Filters a plugin's response headers before they reach the wire.
///
/// Drops the hop-by-hop set (RFC 9110 §7.6.1) plus the two the framework
/// owns — `Content-Length` (computed from the body the host actually sends)
/// and `Set-Cookie` (session cookies belong to the framework, not to a
/// plugin).
///
/// Entries whose name or value is not valid header syntax are dropped as
/// well: one malformed pair from a guest must not fail the whole response.
///
/// Returns the surviving headers already parsed into [`HeaderName`] and
/// [`HeaderValue`] (names are lowercased by `HeaderName` itself), so the
/// response builder consumes validated types instead of re-parsing each pair
/// and the value is moved instead of cloned.
#[must_use]
pub fn sanitize_response_headers(headers: &[(String, String)]) -> Vec<(HeaderName, HeaderValue)> {
    const FORBIDDEN: [&str; 10] = [
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        "content-length",
        "set-cookie",
    ];
    headers
        .iter()
        .filter_map(|(raw_name, value)| {
            // `HeaderName::from_bytes` validates and lowercases in one pass.
            let Ok(name) = HeaderName::from_bytes(raw_name.as_bytes()) else {
                warn!(header = %raw_name, "dropping invalid response header name");
                return None;
            };
            if FORBIDDEN.contains(&name.as_str()) {
                warn!(header = %name, "dropping forbidden response header");
                return None;
            }
            let Ok(value) = HeaderValue::from_bytes(value.as_bytes()) else {
                warn!(header = %name, "dropping invalid response header value");
                return None;
            };
            Some((name, value))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::sanitize_response_headers;
    use reqwest::header::{HeaderName, HeaderValue};

    fn pairs(headers: &[(&str, &str)]) -> Vec<(String, String)> {
        headers
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    /// The returned pairs are already parsed: the name is lowercase and the
    /// value is the exact bytes the guest sent.
    fn parsed(headers: &[(HeaderName, HeaderValue)]) -> Vec<(String, String)> {
        headers
            .iter()
            .map(|(name, value)| {
                (
                    name.as_str().to_string(),
                    value.to_str().expect("ASCII test value").to_string(),
                )
            })
            .collect()
    }

    /// Hop-by-hop (RFC 9110 §7.6.1) and the framework-owned pair never reach
    /// the wire, no matter how the guest cases them.
    #[test]
    fn forbidden_headers_are_dropped() {
        let kept = sanitize_response_headers(&pairs(&[
            ("Connection", "keep-alive"),
            ("keep-alive", "timeout=5"),
            ("proxy-authenticate", "Basic"),
            ("proxy-authorization", "Basic Zm9v"),
            ("te", "trailers"),
            ("trailer", "x-checksum"),
            ("transfer-encoding", "chunked"),
            ("Upgrade", "h2c"),
            ("Content-Length", "999"),
            ("SET-COOKIE", "sid=1"),
            ("x-allowed", "yes"),
        ]));
        assert_eq!(
            parsed(&kept),
            vec![("x-allowed".to_string(), "yes".to_string())]
        );
    }

    /// Names are lowercased once, so `content-type` detection downstream is
    /// a plain equality check; valid custom headers survive verbatim and are
    /// returned as typed, pre-validated pairs.
    #[test]
    fn names_are_normalized_and_valid_headers_survive() {
        let kept = sanitize_response_headers(&pairs(&[
            ("Content-Type", "application/json"),
            ("X-Custom", "value"),
        ]));
        assert_eq!(
            parsed(&kept),
            vec![
                ("content-type".to_string(), "application/json".to_string()),
                ("x-custom".to_string(), "value".to_string()),
            ]
        );
        assert_eq!(kept[0].0, HeaderName::from_static("content-type"));
    }

    /// Malformed names/values are skipped (one bad pair must not fail the
    /// whole response builder).
    #[test]
    fn invalid_header_syntax_is_dropped() {
        let kept = sanitize_response_headers(&pairs(&[
            ("bad header", "value"),
            ("x-good", "value"),
            ("x-bad-value", "line\nbreak"),
        ]));
        assert_eq!(
            parsed(&kept),
            vec![("x-good".to_string(), "value".to_string())]
        );
    }
}
