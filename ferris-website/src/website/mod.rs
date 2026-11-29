//! Website/CMS module.
//!
//! Mirrors Frappe's `Web Page` doctype and `Website Route` routing: pages are
//! registered by route, resolved case-insensitively, and exported as full HTML
//! with SEO meta tags and a generated `sitemap.xml`.
//!
//! Split by concern: [`page`] (registry, raw HTML fallback and sitemap),
//! [`blog`] (posts and their store), [`form`] (the raw public form and its
//! submission), [`portal`] (stored route resolution, settings and sitemap
//! routes), [`settings`] (the `Website Settings` chrome) and [`discussion`]
//! (threaded comments).

mod blog;
mod discussion;
mod form;
mod page;
mod portal;
mod settings;

#[cfg(test)]
mod tests;

pub use blog::{Blog, BlogPost};
pub use discussion::{Comment, Discussion};
pub use form::{PUBLIC_SUBMISSION_DOCTYPES, WebForm};
pub use page::{RenderedPage, WebPage, WebsiteRouter, normalize_route, render_raw_document};
pub use portal::{PublicRoute, published_routes, resolve_public_route, site_settings};
pub use settings::{SiteSettings, sanitize_head_html};
