//! Pages: the `Web Page` model, its in-memory registry and the HTML/sitemap
//! renderer.
//!
//! A stored `Web Page` may carry a complete `html` document (plus its `css` and
//! `javascript`). When it does, that document is served as authored: the site
//! owner is writing code, not content for a template. Only `main_section`
//! (legacy rows) goes through the Markdown/allowlist renderer and the shared
//! site chrome.
//!
//! The code is administrator-authored, but the response is still delivered with
//! the site's CSP: every inline `<script>` receives the per-response nonce and
//! inline event handlers (`onclick=…`) stay blocked. See
//! [`render_raw_document`].

use std::collections::HashMap;
use std::sync::RwLock;

use ferris_core::{Error, Result, ValidationError, Value};
use ferris_web_shared::html::{escape_html, sanitize_html};

use super::settings::SiteSettings;

/// A CMS page.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WebPage {
    pub route: String,
    pub title: String,
    /// Rendered HTML content (the mapping's MDX is compiled ahead of time).
    ///
    /// This is the legacy `main_section` body; [`Self::html`] wins when set.
    pub content: String,
    /// Raw HTML document served as the page when non-empty.
    pub html: String,
    /// Raw CSS injected into the document's `<head>`.
    pub css: String,
    /// Raw JavaScript injected into the document's `<body>` as a nonce'd script.
    pub javascript: String,
    pub template: String,
    pub published: bool,
    pub meta_tags: HashMap<String, String>,
}

impl WebPage {
    pub fn new(
        route: impl Into<String>,
        title: impl Into<String>,
        content: impl Into<String>,
    ) -> Self {
        Self {
            route: normalize_route(&route.into()),
            title: title.into(),
            content: content.into(),
            html: String::new(),
            css: String::new(),
            javascript: String::new(),
            template: "layout/main".to_string(),
            published: false,
            meta_tags: HashMap::new(),
        }
    }

    /// Whether the page is served as raw HTML.
    #[must_use]
    pub fn is_raw(&self) -> bool {
        !self.html.trim().is_empty()
    }

    pub fn published(mut self) -> Self {
        self.published = true;
        self
    }

    pub fn with_template(mut self, template: impl Into<String>) -> Self {
        self.template = template.into();
        self
    }

    /// Build a page from an MDX/Markdown source with front matter.
    ///
    /// `title`, `template` and other front-matter keys become the page title,
    /// template and meta tags; the body is rendered to HTML.
    pub fn from_markdown(route: impl Into<String>, source: &str) -> Self {
        let rendered = crate::markdown::render_page(source);
        let mut page = WebPage::new(
            route,
            rendered.front_matter.title.clone().unwrap_or_default(),
            rendered.html,
        );
        if let Some(template) = rendered.front_matter.template {
            page.template = template;
        }
        page.meta_tags = rendered.front_matter.meta;
        page
    }

    pub fn with_meta(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.meta_tags.insert(name.into(), value.into());
        self
    }

    /// Build the public page a stored `Web Page` row describes.
    ///
    /// This is the only place the CMS row becomes a servable page, so the
    /// publication rule lives here and every caller inherits it: `None` for a
    /// draft (or a row without a route), which is what keeps a draft out of a
    /// direct load even when the caller read the row without a filter.
    ///
    /// `html`, `javascript` and `css` are copied verbatim: they are the page,
    /// and a `System Manager` authored them. When `html` is empty the legacy
    /// `main_section` path still applies (`content_type = "Markdown"` renders
    /// the source, anything else passes the HTML through the shared allowlist
    /// [`sanitize_html`]).
    pub fn from_value(value: &Value) -> Option<Self> {
        let route = value.get("route").and_then(Value::as_str)?.trim();
        if route.is_empty() || !stored_flag(value.get("published")) {
            return None;
        }
        let title = value
            .get("title")
            .and_then(Value::as_str)
            .filter(|title| !title.trim().is_empty())
            .unwrap_or(route);
        let text = |field: &str| {
            value
                .get(field)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        let source = value
            .get("main_section")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let content = if value.get("content_type").and_then(Value::as_str) == Some("Markdown") {
            crate::markdown::render(source)
        } else {
            sanitize_html(source)
        };
        let mut page = Self::new(route, title, content).published();
        page.html = text("html");
        page.css = text("css");
        page.javascript = text("javascript");
        if let Some(description) = value
            .get("meta_description")
            .and_then(Value::as_str)
            .filter(|description| !description.trim().is_empty())
        {
            page = page.with_meta("description", description);
        }
        Some(page)
    }

    /// The raw document for this page: the stored `html` with `css` in the head
    /// and `javascript` in the body, every `<script>` carrying `nonce`.
    #[must_use]
    pub fn render_raw(&self, nonce: &str) -> String {
        render_raw_document(&self.html, &self.css, &self.javascript, nonce)
    }
}

/// Whether a stored value is a truthy flag.
///
/// A `Check` column reaches Rust as a JSON bool, but a SQLite row that skipped
/// the engine's coercion arrives as `0`/`1`, and older rows may carry a string.
/// Reading all three here keeps "published" from silently reading as false (or,
/// worse, as true for the string `"0"`).
pub(super) fn stored_flag(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_i64().is_some_and(|n| n != 0),
        Some(Value::Decimal(number)) => !number.is_zero(),
        Some(Value::String(text)) => matches!(text.trim(), "1" | "true" | "True" | "yes"),
        _ => false,
    }
}

/// A fully rendered page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedPage {
    pub title: String,
    pub html: String,
}

/// In-memory page registry and renderer.
#[derive(Default)]
pub struct WebsiteRouter {
    pages: RwLock<HashMap<String, WebPage>>,
}

impl WebsiteRouter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register (or replace) a page. The route is normalised to a leading slash.
    pub fn register(&self, page: WebPage) -> Result<()> {
        if page.route.trim().is_empty() {
            return Err(Error::Validation(ValidationError::Required(
                "page route".to_string(),
            )));
        }
        let route = normalize_route(&page.route);
        let normalized = WebPage {
            route: route.clone(),
            ..page
        };
        self.pages
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(route, normalized);
        Ok(())
    }

    /// Resolve a published page by route. Draft pages are never served.
    pub fn get(&self, route: &str) -> Option<WebPage> {
        let route = normalize_route(route);
        self.pages
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&route)
            .filter(|page| page.published)
            .cloned()
    }

    /// List published routes.
    pub fn published_routes(&self) -> Vec<String> {
        let mut routes: Vec<String> = self
            .pages
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|page| page.published)
            .map(|page| page.route.clone())
            .collect();
        routes.sort();
        routes
    }

    /// Render a page to a complete HTML document, or `None` when absent/unpublished.
    pub fn render(&self, route: &str) -> Option<RenderedPage> {
        let page = self.get(route)?;
        Some(self.render_page(&page))
    }

    /// Render a specific page.
    ///
    /// A raw page needs a nonce; this convenience entry point has none, so it
    /// is only for the legacy `main_section` path and for tests that provide
    /// their own via [`Self::render_page_with`].
    pub fn render_page(&self, page: &WebPage) -> RenderedPage {
        self.render_page_with(page, &SiteSettings::default(), "")
    }

    /// Render a page with the install-wide `Website Settings` chrome.
    ///
    /// A raw page is returned as authored (plus `css`/`javascript` and the
    /// nonce); the settings chrome is only applied to the legacy
    /// `main_section` path, whose body keeps the shared allowlist.
    pub fn render_page_with(
        &self,
        page: &WebPage,
        settings: &SiteSettings,
        nonce: &str,
    ) -> RenderedPage {
        if page.is_raw() {
            return RenderedPage {
                title: page.title.clone(),
                html: page.render_raw(nonce),
            };
        }
        let mut meta: Vec<(String, String)> = page
            .meta_tags
            .iter()
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        meta.sort_by(|left, right| left.0.cmp(&right.0));
        let body = sanitize_html(&page.content);
        let html = settings.render_document(&page.title, &meta, "en", "", &body);
        RenderedPage {
            title: settings.title(&page.title),
            html,
        }
    }

    /// Generate a `sitemap.xml` body for all published pages.
    pub fn sitemap(&self, base_url: &str) -> String {
        let base = base_url.trim_end_matches('/');
        let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        xml.push_str("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
        for route in self.published_routes() {
            xml.push_str(&format!(
                "  <url><loc>{}{}</loc></url>\n",
                escape_xml(base),
                escape_xml(&route)
            ));
        }
        xml.push_str("</urlset>\n");
        xml
    }
}

/// Normalise a route to lowercase `/path` with no trailing slash (except root).
///
/// Lowercasing makes lookups case-insensitive, matching Frappe's website routing.
pub fn normalize_route(route: &str) -> String {
    let trimmed = route.trim().to_lowercase();
    if trimmed.is_empty() || trimmed == "/" {
        return "/".to_string();
    }
    let with_slash = if trimmed.starts_with('/') {
        trimmed
    } else {
        format!("/{trimmed}")
    };
    with_slash.trim_end_matches('/').to_string()
}

/// Serve stored `html` as a complete document.
///
/// * `css` is injected into `<head>` (before `</head>`, or as a `<style>` at
///   the top of the body when the document has no head).
/// * `javascript` is injected before `</body>` as `<script nonce="…">`.
/// * every `<script>` in the document that has no `nonce` receives the same
///   value, so the CSP `script-src 'nonce-…'` admits it.
///
/// The HTML is **not** sanitised: it is administrator-authored code, the same
/// trust boundary as a site template. The CSP is not relaxed for it — an
/// `onclick=` attribute still does not execute, and a script injected without
/// the nonce is blocked — so inline handlers are refused by design. Site code
/// belongs in `<script>` elements or in the `javascript` field.
#[must_use]
pub fn render_raw_document(html: &str, css: &str, javascript: &str, nonce: &str) -> String {
    let mut document = if contains_ci(html, "<html") {
        let mut document = html.to_string();
        if !css.trim().is_empty() {
            inject_style(&mut document, css);
        }
        if !javascript.trim().is_empty() {
            inject_script(&mut document, javascript, nonce);
        }
        document
    } else {
        let mut document = String::from("<!doctype html><html><head><meta charset=\"utf-8\">");
        if !css.trim().is_empty() {
            document.push_str("<style>");
            document.push_str(css);
            document.push_str("</style>");
        }
        document.push_str("</head><body>");
        document.push_str(html);
        if !javascript.trim().is_empty() {
            document.push_str(&script_tag(javascript, nonce));
        }
        document.push_str("</body></html>");
        document
    };
    add_nonce_to_scripts(&mut document, nonce);
    document
}

/// Add ` nonce="…"` to every opening `<script>` tag that lacks one.
fn add_nonce_to_scripts(document: &mut String, nonce: &str) {
    if nonce.is_empty() {
        return;
    }
    let lower = document.to_ascii_lowercase();
    let mut out = String::with_capacity(document.len() + 64);
    let mut cursor = 0;
    while let Some(offset) = lower[cursor..].find("<script") {
        let start = cursor + offset;
        let after = start + "<script".len();
        let is_tag = document[after..]
            .chars()
            .next()
            .is_some_and(|c| c == '>' || c == '/' || c.is_ascii_whitespace());
        if !is_tag {
            out.push_str(&document[cursor..after]);
            cursor = after;
            continue;
        }
        let Some(end_offset) = document[after..].find('>') else {
            out.push_str(&document[cursor..]);
            cursor = document.len();
            break;
        };
        let end = after + end_offset;
        out.push_str(&document[cursor..after]);
        if !has_nonce_attribute(&lower[start..=end]) {
            out.push_str(" nonce=\"");
            out.push_str(&escape_html(nonce));
            out.push('"');
        }
        out.push_str(&document[after..=end]);
        cursor = end + 1;
    }
    out.push_str(&document[cursor..]);
    *document = out;
}

/// Whether the tag substring already names a `nonce` attribute.
fn has_nonce_attribute(tag: &str) -> bool {
    let mut cursor = 0;
    while let Some(offset) = tag[cursor..].find("nonce") {
        let start = cursor + offset;
        let before = tag[..start].chars().next_back();
        let after = tag[start + "nonce".len()..].chars().next();
        // An attribute name starts after whitespace; a `nonce` inside another
        // attribute's value (`src="/nonce=1.js"`) is not the attribute.
        let name_boundary = before.is_none_or(char::is_whitespace);
        let value_boundary = after.is_none_or(|c| c.is_ascii_whitespace() || c == '=' || c == '>');
        if name_boundary && value_boundary {
            return true;
        }
        cursor = start + "nonce".len();
    }
    false
}

fn inject_style(document: &mut String, css: &str) {
    let style = format!("<style>{css}</style>");
    for marker in ["</head>", "<body"] {
        if let Some(index) = find_ci(document, marker) {
            document.insert_str(index, &style);
            return;
        }
    }
    if let Some(index) = find_ci(document, "<head")
        && let Some(end) = document[index..].find('>')
    {
        document.insert_str(index + end + 1, &style);
        return;
    }
    document.push_str(&style);
}

fn inject_script(document: &mut String, javascript: &str, nonce: &str) {
    let script = script_tag(javascript, nonce);
    if let Some(index) = find_ci(document, "</body>") {
        document.insert_str(index, &script);
    } else {
        document.push_str(&script);
    }
}

fn script_tag(javascript: &str, nonce: &str) -> String {
    if nonce.is_empty() {
        format!("<script>{javascript}</script>")
    } else {
        format!(
            "<script nonce=\"{}\">{javascript}</script>",
            escape_html(nonce)
        )
    }
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    find_ci(haystack, needle).is_some()
}

/// Byte offset of `needle` in `haystack`, ASCII case-insensitively.
fn find_ci(haystack: &str, needle: &str) -> Option<usize> {
    haystack
        .to_ascii_lowercase()
        .find(&needle.to_ascii_lowercase())
}

fn escape_xml(value: &str) -> String {
    escape_html(value).replace('\'', "&apos;")
}
