//! Install-wide public-site chrome: the `Website Settings` Single projected
//! into the HTML every page and form renders.
//!
//! # Trust boundary
//!
//! `head_html` is authored by a `System Manager`, so it is not caller data —
//! but it is also not trusted markup: a stored value must not become a way to
//! run code on the public site. It goes through [`sanitize_head_html`], a small
//! allowlist that keeps `<meta>` (verification, Open Graph) and `<link>`
//! (icons, canonical, stylesheet) and drops every other tag, comment and
//! attribute. `<script>`, `<style>`, `on*` handlers and `javascript:`/`data:`
//! targets never survive.
//!
//! The `google_analytics_id` is validated and published as a `<meta>` value.
//! The tracking snippet is deliberately **not** emitted: the router's CSP keeps
//! `script-src 'self'` and `connect-src 'self'`, and a page cannot relax it.
//! An operator that needs the collector must front it with the same origin (or
//! change the policy deliberately), which is out of this surface's scope.
//!
//! `footer_html` is body content, so it uses the shared fragment allowlist
//! ([`sanitize_html`]) — the same one that sanitises stored page bodies: text,
//! headings, lists and `http(s)`/`mailto` links survive, while images, inline
//! styles and scripts do not. A footer that needs a logo needs a theme, not a
//! wider allowlist here.

use std::fmt::Write as _;

use ferris_core::Value;
use ferris_web_shared::html::{escape_html, sanitize_html};

use super::page::stored_flag;

/// The install-wide public-site defaults read from the `Website Settings`
/// Single.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SiteSettings {
    pub title_prefix: String,
    /// Sanitised at render time, never stored back.
    pub head_html: String,
    pub footer_html: String,
    pub favicon: String,
    pub meta_image: String,
    pub google_analytics_id: String,
    /// Raw `robots.txt` body authored by the operator.
    pub robots_txt: String,
    /// Whether crawlers may index the site. A missing row means "yes": the
    /// `DocType` declares `1` by default and an empty Single was never saved.
    pub enable_google_indexing: bool,
}

impl SiteSettings {
    /// Project the stored `Website Settings` row.
    #[must_use]
    pub fn from_value(value: &Value) -> Self {
        let text = |field: &str| {
            value
                .get(field)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string()
        };
        Self {
            title_prefix: text("title_prefix"),
            head_html: text("head_html"),
            footer_html: text("footer_html"),
            favicon: text("favicon"),
            meta_image: text("meta_image"),
            google_analytics_id: text("google_analytics_id"),
            robots_txt: text("robots_txt"),
            enable_google_indexing: value
                .get("enable_google_indexing")
                .map_or(true, |flag| stored_flag(Some(flag))),
        }
    }

    /// The `<title>` prefix applied to a page title.
    #[must_use]
    pub fn title(&self, title: &str) -> String {
        format!("{}{}", self.title_prefix, title)
    }

    /// The complete public document for `body`.
    ///
    /// `meta` adds page-specific `<meta name content>` pairs (description, …);
    /// `inline_style` is the standalone form's system-colour sheet. The result
    /// is a `<!doctype html>` document with the charset/viewport, the settings
    /// head, the sanitised footer and no cache assumptions.
    #[must_use]
    pub fn render_document(
        &self,
        title: &str,
        meta: &[(String, String)],
        lang: &str,
        inline_style: &str,
        body: &str,
    ) -> String {
        let mut head = String::new();
        head.push_str("<meta charset=\"utf-8\">");
        head.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
        let _ = write!(head, "<title>{}</title>", escape_html(&self.title(title)));
        for (name, value) in meta {
            let _ = write!(
                head,
                "<meta name=\"{}\" content=\"{}\">",
                escape_html(name),
                escape_html(value)
            );
        }
        if let Some(href) = safe_resource_url(&self.meta_image) {
            let _ = write!(
                head,
                "<meta property=\"og:image\" content=\"{}\">",
                escape_html(&href)
            );
        }
        if let Some(href) = safe_resource_url(&self.favicon) {
            let _ = write!(head, "<link rel=\"icon\" href=\"{}\">", escape_html(&href));
        }
        if is_measurement_id(&self.google_analytics_id) {
            let _ = write!(
                head,
                "<meta name=\"google-analytics-id\" content=\"{}\">",
                escape_html(&self.google_analytics_id)
            );
        }
        head.push_str(&sanitize_head_html(&self.head_html));
        if !inline_style.is_empty() {
            let _ = write!(head, "<style>{}</style>", escape_html(inline_style));
        }
        let footer = sanitize_html(&self.footer_html);
        format!(
            "<!doctype html><html lang=\"{}\"><head>{head}</head><body>{body}{footer}</body></html>",
            escape_html(if lang.is_empty() { "en" } else { lang })
        )
    }
}

/// Keep the safe subset of a stored `head_html` fragment.
///
/// Only `<meta>` and `<link>` survive: a verification tag, robots policy,
/// Open Graph data, an icon, a canonical URL or a same-origin stylesheet. Every
/// other tag is dropped with its attributes, so no script, event handler or
/// style can be injected through the Single. The input is scanned tag by tag;
/// text outside a tag is ignored (a `<head>` fragment has none).
#[must_use]
pub fn sanitize_head_html(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(open) = rest.find('<') {
        let after = &rest[open..];
        // An unterminated tag is not parsed by a browser either: drop the tail.
        let Some(close) = after.find('>') else {
            break;
        };
        let raw_tag = &after[1..close];
        rest = &after[close + 1..];
        let trimmed = raw_tag.trim_start_matches('/').trim();
        let name_end = trimmed
            .find(|c: char| c.is_ascii_whitespace() || c == '/')
            .unwrap_or(trimmed.len());
        let name = trimmed[..name_end].to_ascii_lowercase();
        let attributes = parse_attributes(&trimmed[name_end..]);
        match name.as_str() {
            "meta" => {
                let key = attributes
                    .iter()
                    .find(|(name, _)| name == "name" || name == "property")
                    .map(|(name, value)| (name.as_str(), value.as_str()));
                let content = attributes
                    .iter()
                    .find(|(name, _)| name == "content")
                    .map(|(_, value)| value.as_str());
                if let (Some((key_name, key_value)), Some(content)) = (key, content)
                    && !key_value.is_empty()
                {
                    let _ = write!(
                        out,
                        "<meta {}=\"{}\" content=\"{}\">",
                        key_name,
                        escape_html(key_value),
                        escape_html(content)
                    );
                }
            }
            "link" => {
                let attribute = |want: &str| {
                    attributes
                        .iter()
                        .find(|(name, _)| name == want)
                        .map(|(_, value)| value.as_str())
                };
                let rel = attribute("rel").unwrap_or_default().to_ascii_lowercase();
                // A stylesheet is a document the browser fetches and applies:
                // keep it same-origin. The other relations are data the browser
                // consumes (icon, canonical, manifest), so an absolute
                // `http(s)` URL is acceptable there.
                let fetchable = matches!(rel.as_str(), "stylesheet" | "preload");
                let href = attribute("href")
                    .and_then(safe_resource_url)
                    .filter(|href| !fetchable || href.starts_with('/'));
                if is_allowed_link_rel(&rel)
                    && let Some(href) = href
                {
                    let _ = write!(
                        out,
                        "<link rel=\"{}\" href=\"{}\"",
                        escape_html(&rel),
                        escape_html(&href)
                    );
                    for extra in ["sizes", "type", "media"] {
                        if let Some(value) = attribute(extra) {
                            let _ = write!(out, " {}=\"{}\"", extra, escape_html(value));
                        }
                    }
                    out.push('>');
                }
            }
            _ => {}
        }
    }
    out
}

/// `rel` values a stored `<link>` may name.
fn is_allowed_link_rel(rel: &str) -> bool {
    matches!(
        rel,
        "icon"
            | "shortcut icon"
            | "apple-touch-icon"
            | "manifest"
            | "canonical"
            | "alternate"
            | "stylesheet"
            | "preload"
    )
}

/// Parse `name=value` pairs out of a tag's attribute substring.
///
/// Deliberately tiny: names are lowercased, values may be single-, double-
/// quoted or bare, and bare boolean attributes get an empty value. Anything
/// malformed is skipped, never guessed.
fn parse_attributes(raw: &str) -> Vec<(String, String)> {
    let mut attributes = Vec::new();
    let mut rest = raw.trim();
    while !rest.is_empty() {
        let rest_trimmed = rest.trim_start();
        let name_end = rest_trimmed
            .find(|c: char| c.is_ascii_whitespace() || c == '=' || c == '/')
            .unwrap_or(rest_trimmed.len());
        if name_end == 0 {
            rest = &rest_trimmed[1..];
            continue;
        }
        let name = rest_trimmed[..name_end].to_ascii_lowercase();
        let after_name = &rest_trimmed[name_end..];
        let (value, remainder) = match after_name.trim_start().strip_prefix('=') {
            None => (String::new(), after_name),
            Some(after_eq) => {
                let after_eq = after_eq.trim_start();
                let mut chars = after_eq.chars();
                match chars.next() {
                    Some(quote @ ('"' | '\'')) => {
                        let body = &after_eq[quote.len_utf8()..];
                        match body.find(quote) {
                            Some(end) => (body[..end].to_string(), &body[end + 1..]),
                            None => (body.to_string(), ""),
                        }
                    }
                    _ => {
                        let end = after_eq.find(char::is_whitespace).unwrap_or(after_eq.len());
                        (after_eq[..end].to_string(), &after_eq[end..])
                    }
                }
            }
        };
        attributes.push((name, value));
        rest = remainder;
    }
    attributes
}

/// Whether a stored URL is safe to put in an attribute.
///
/// Public assets are same-origin paths (`/files/…`) or absolute `http(s)` URLs.
/// A scheme such as `javascript:`/`data:` is refused.
#[must_use]
pub fn safe_resource_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    if url.is_empty() || url.chars().any(char::is_control) {
        return None;
    }
    if let Some(rest) = url.strip_prefix('/') {
        // `//host` is protocol-relative, not a local path.
        return (!rest.starts_with('/')).then(|| url.to_string());
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return Some(url.to_string());
    }
    None
}

/// Whether a value looks like a Google Analytics/Ads measurement id.
///
/// The id is only emitted as a `<meta>` value today, but validating it keeps a
/// malformed or hostile string out of the document and leaves the door open for
/// a same-origin collector later.
#[must_use]
pub fn is_measurement_id(raw: &str) -> bool {
    let value = raw.trim();
    let Some((prefix, rest)) = value.split_once('-') else {
        return false;
    };
    matches!(prefix, "G" | "UA" | "GT" | "AW" | "DC")
        && !rest.is_empty()
        && rest.len() <= 32
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> SiteSettings {
        SiteSettings {
            title_prefix: "Ferris · ".to_string(),
            head_html: "<meta name=\"google-site-verification\" content=\"abc\">\
                        <script>alert(1)</script>\
                        <link rel=\"icon\" href=\"/files/fav.png\">\
                        <link rel=\"stylesheet\" href=\"https://evil.test/x.css\">\
                        <meta http-equiv=\"refresh\" content=\"0;url=https://evil.test\">"
                .to_string(),
            footer_html: "<p>© Ferris</p><script>alert(1)</script>".to_string(),
            favicon: "/files/favicon.ico".to_string(),
            meta_image: "javascript:alert(1)".to_string(),
            google_analytics_id: "G-ABC123".to_string(),
            robots_txt: String::new(),
            enable_google_indexing: true,
        }
    }

    #[test]
    fn head_html_keeps_meta_and_link_and_drops_code() {
        let sanitised = sanitize_head_html(&settings().head_html);
        assert!(sanitised.contains("google-site-verification"));
        assert!(sanitised.contains("<link rel=\"icon\" href=\"/files/fav.png\">"));
        assert!(
            !sanitised.contains("stylesheet"),
            "a stylesheet must be same-origin, not an arbitrary fetch"
        );
        assert!(!sanitised.contains("<script"));
        assert!(!sanitised.contains("alert(1)"));
        assert!(!sanitised.contains("http-equiv"));
        assert!(!sanitised.contains("refresh"));
    }

    #[test]
    fn the_document_carries_the_prefix_icon_footer_and_ga_meta() {
        let html = settings().render_document("Inicio", &[], "es", "", "<p>Hola</p>");
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains("<title>Ferris · Inicio</title>"));
        assert!(html.contains("rel=\"icon\" href=\"/files/favicon.ico\""));
        assert!(html.contains("name=\"google-analytics-id\" content=\"G-ABC123\""));
        assert!(
            !html.contains("og:image"),
            "a javascript: target is refused"
        );
        assert!(html.contains("<p>© Ferris</p>"));
        assert!(!html.contains("<script"));
    }

    #[test]
    fn a_measurement_id_must_have_a_known_prefix_and_shape() {
        assert!(is_measurement_id("G-ABC123"));
        assert!(is_measurement_id("UA-12345-1"));
        assert!(!is_measurement_id("G-"));
        assert!(!is_measurement_id("X-ABC"));
        assert!(!is_measurement_id("G-AB C"));
        assert!(!is_measurement_id("<script>"));
    }

    #[test]
    fn resource_urls_are_local_or_http() {
        assert_eq!(
            safe_resource_url("/files/a.png").as_deref(),
            Some("/files/a.png")
        );
        assert_eq!(
            safe_resource_url("https://cdn.test/a.png").as_deref(),
            Some("https://cdn.test/a.png")
        );
        assert!(safe_resource_url("//evil.test/a.png").is_none());
        assert!(safe_resource_url("data:text/html,x").is_none());
        assert!(safe_resource_url("javascript:alert(1)").is_none());
    }

    #[test]
    fn indexing_defaults_on_for_a_missing_single() {
        let missing = SiteSettings::from_value(&Value::Object(ferris_core::Map::new()));
        assert!(missing.enable_google_indexing);
        let disabled = SiteSettings::from_value(&ferris_core::value!({
            "enable_google_indexing": false,
        }));
        assert!(!disabled.enable_google_indexing);
    }
}
