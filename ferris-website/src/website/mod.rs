//! Website/CMS module.
//!
//! Mirrors Frappe's `Web Page` doctype and `Website Route` routing: pages are
//! registered by route, resolved case-insensitively, and exported as full HTML
//! with SEO meta tags and a generated `sitemap.xml`.
//!
//! Split by concern: [`page`] (registry, HTML and sitemap), [`blog`] (posts and
//! their store), [`form`] (public forms and submission validation),
//! [`portal_form`] (the authenticated owner portal over submissions),
//! [`settings`] (the `Website Settings` chrome) and [`discussion`] (threaded
//! comments).

mod blog;
mod discussion;
mod form;
mod page;
mod portal;
mod portal_form;
mod settings;

#[cfg(test)]
mod tests;

pub use blog::{Blog, BlogPost};
pub use discussion::{Comment, Discussion};
pub use form::{WebForm, WebFormField, safe_success_url};
pub use page::{RenderedPage, WebPage, WebsiteRouter, normalize_route};
pub use portal::{PublicRoute, resolve_public_route};
pub use portal_form::{
    delete_submission, get_submission, list_submissions, load_form, published_routes,
    route_inventory, site_settings, update_submission,
};
pub use settings::{SiteSettings, sanitize_head_html};
