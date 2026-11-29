//! The CMS/public-site surface, independent of the Desk UI.
//!
//! Extracted from `ferris-web` (ADR 0002): the `Website` DocTypes, their
//! workspace, the Markdown renderer and the page/blog/form/portal renderers.
//! Nothing here depends on Leptos, so `ferris-server` can serve the public site
//! (and register the CMS catalogue) without compiling the Desk.

#![forbid(unsafe_code)]

pub mod doctypes;
pub mod markdown;
pub mod website;
pub mod workspaces;

pub use website::{
    Blog, BlogPost, Comment, Discussion, RenderedPage, SiteSettings, WebForm, WebFormField,
    WebPage, WebsiteRouter, normalize_route, safe_success_url,
};
