//! Stored public routes: the `Web Page`, `Web Form` and `Dashboard` rows that
//! answer a direct load, resolved from the database with a short-lived cache.
//!
//! The router talks to this module instead of querying the engine itself, so
//! the publication rule and the cache live with the models they serve. It is
//! deliberately HTTP-free: the caller decides how a [`PublicRoute`] becomes a
//! response, which is what keeps the lookup testable without a server.
//!
//! A `Web Form` is a raw HTML page too: the GET answer is the stored document,
//! never a form generated from metadata. Its POST is handled by the host.

use std::collections::HashMap;
use std::sync::{LazyLock, RwLock};
use std::time::{Duration, Instant};

use ferris_api::DocStore;
use ferris_core::{Error, Value};
use ferris_db::Db;
use ferris_document::ListQuery;

use super::settings::SiteSettings;
use super::{WebForm, WebPage, normalize_route};

/// How long a stored route is trusted before the database is consulted again.
///
/// 30 seconds keeps a hot page from costing one query per request while still
/// making a Desk edit (publish, unpublish, rename) visible on the next page
/// load, not on the next restart. The cache is a lookup accelerator only: the
/// publication rule is applied by the model ([`WebPage::from_value`] /
/// [`WebForm::from_value`]) whether the row came from the cache or the engine.
const ROUTE_CACHE_TTL: Duration = Duration::from_secs(30);

/// Upper bound on cached routes. A site with more distinct public routes than
/// this is past the point where a process-wide map should keep growing.
const ROUTE_CACHE_MAX: usize = 512;

/// How many rows a case-insensitive route lookup may consider before it picks
/// the exact match. A CMS table is small, and a bounded scan keeps a mistaken
/// `like` from loading the whole table.
const ROUTE_MATCH_LIMIT: u32 = 25;

/// Upper bound on the routes a sitemap scan materialises.
const MAX_ROUTE_ROWS: u32 = 2_000;

/// What a stored route serves.
#[derive(Clone)]
pub enum PublicRoute {
    /// A published `Web Page`, rendered server-side.
    Page(WebPage),
    /// A published `Web Form`: its raw HTML on GET, its submission on POST.
    Form(WebForm),
    /// A Desk dashboard document: the client resolves it from the UI feed, so
    /// serving the SSR shell is enough to make a direct load work.
    Dashboard,
    /// Nothing public lives at the path.
    NotFound,
}

/// One cached resolution and the instant it was stored.
struct CachedRoute {
    route: PublicRoute,
    at: Instant,
}

/// Keyed by `(Db::id, route)`: two pools can hold different `Web Page` rows
/// for the same path, and a cache keyed by path alone would serve one site's
/// page on the other. The id is process-unique per pool, clones share it.
static ROUTE_CACHE: LazyLock<RwLock<HashMap<(u64, String), CachedRoute>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

/// What the database stores at `path`, through the short-lived cache.
///
/// The cache only holds successful lookups: a storage failure must not pin the
/// route to "missing" for the whole TTL.
///
/// # Errors
///
/// The metadata/storage error of the lookup. A caller that answers 404 on it
/// must not cache that answer.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
pub async fn resolve_public_route(pool: &Db, path: &str) -> Result<PublicRoute, Error> {
    let route_key = normalize_route(path);
    let key = (pool.id(), route_key.clone());
    if let Some(route) = cached_route(&key) {
        return Ok(route);
    }
    let route = lookup_stored(pool, &route_key).await?;
    remember_route(key, &route);
    Ok(route)
}

/// What the database stores at `route`, in precedence order.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn lookup_stored(pool: &Db, route: &str) -> Result<PublicRoute, Error> {
    if let Some(row) = stored_row(pool, "Web Page", route, RouteMatch::Normalized).await?
        && let Some(page) = WebPage::from_value(&row)
    {
        return Ok(PublicRoute::Page(page));
    }
    if let Some(row) = stored_row(pool, "Web Form", route, RouteMatch::Normalized).await?
        && let Some(form) = WebForm::from_value(&row)
    {
        return Ok(PublicRoute::Form(form));
    }
    // A Desk dashboard document: `Dashboard` rows are read as site-wide UI by
    // the feed, so their route only needs the shell to be server-rendered.
    if stored_row(
        pool,
        ferris_api::dashboards::DASHBOARD,
        route,
        RouteMatch::Exact,
    )
    .await?
    .is_some()
    {
        return Ok(PublicRoute::Dashboard);
    }
    Ok(PublicRoute::NotFound)
}

/// How a stored `route` is compared with the request path.
#[derive(Clone, Copy)]
enum RouteMatch {
    /// Byte-exact: a Desk dashboard route is matched by the client with `==`,
    /// so the server must not resolve a different path to it.
    Exact,
    /// Case-insensitive because [`normalize_route`] lowercases a CMS route: a
    /// page authored as `/About` is served at `/about` too. Only an exact match
    /// after normalisation counts, so `/about-us` never answers `/about`.
    Normalized,
}

/// The first row of `doctype` whose `route` matches the requested path, read as
/// the service principal.
///
/// `allow_anonymous(true)` is the explicit opt-in the singles store uses: the
/// row is public site configuration, not a caller's data, so the request must
/// not need a `Read` grant on a `Web Page`/`Web Form` (only System Manager has
/// one). The publication rule is *not* delegated to this flag — the model
/// checks `published` itself.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn stored_row(
    pool: &Db,
    doctype: &str,
    route: &str,
    matching: RouteMatch,
) -> Result<Option<Value>, Error> {
    let meta = ferris_api::effective_meta(pool, doctype).await?;
    let series = meta
        .as_ref()
        .map(|meta| meta.naming_series.clone())
        .unwrap_or_default();
    let mut context = ferris_document::EngineContext::new(doctype, series).allow_anonymous(true);
    if let Some(meta) = &meta {
        context = context.with_meta(meta);
    }
    let mut query = ferris_document::ListQuery {
        limit: Some(ROUTE_MATCH_LIMIT),
        ..Default::default()
    };
    match matching {
        RouteMatch::Exact => {
            query.filters = HashMap::from([("route".to_string(), Value::string(route))]);
        }
        RouteMatch::Normalized => {
            // The request path is normalised (`/about`); a stored route may be
            // authored either way (`about` or `/about`). The SQL prefilter is
            // the *unprefixed* path so both rows reach the exact check below,
            // which rejects a superset such as `/about-us` for `/about`.
            let needle = route.trim_start_matches('/');
            let needle = if needle.is_empty() { "/" } else { needle };
            query.filter_ops = vec![ferris_document::ListFilter {
                field: "route".to_string(),
                op: ferris_document::FilterOp::Like,
                value: Value::string(needle),
                or: false,
            }];
        }
    }
    let (rows, _) = ferris_document::DocumentEngine::new(pool.clone())
        .list(&context, &query)
        .await?;
    let rows: Vec<Value> = match matching {
        RouteMatch::Exact => rows,
        RouteMatch::Normalized => rows
            .into_iter()
            .filter(|row| {
                row.get("route")
                    .and_then(Value::as_str)
                    .is_some_and(|stored| normalized_route_matches(stored, route))
            })
            .collect(),
    };
    Ok(rows.into_iter().next())
}

/// Whether a stored CMS route and the normalised request path name the same
/// page. Only case and a trailing slash are insignificant: `/about-us` is not
/// `/about`.
fn normalized_route_matches(stored: &str, route: &str) -> bool {
    normalize_route(stored) == route
}

/// The install-wide `Website Settings`, read as the service principal.
///
/// The Single is public site configuration, not caller data; the read bypasses
/// the `Read` grant (only `System Manager` has one) without bypassing the write,
/// which stays on the normal API path.
///
/// # Errors
///
/// The storage/metadata error of the read. A missing row is an empty object.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
pub async fn site_settings(pool: &Db) -> Result<SiteSettings, Error> {
    let value = DocStore::read_single_system(pool, "Website Settings").await?;
    Ok(SiteSettings::from_value(&value))
}

/// Every route the built-in `Web Page`/`Web Form` catalogues publish.
///
/// Used by `/sitemap.xml`. Routes are normalised, de-duplicated and sorted so
/// two callers agree on the order.
///
/// # Errors
///
/// The storage/metadata error of either list.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
pub async fn published_routes(pool: &Db) -> Result<Vec<String>, Error> {
    let mut routes = Vec::new();
    for row in list_rows(pool, "Web Page").await? {
        if let Some(page) = WebPage::from_value(&row) {
            routes.push(page.route);
        }
    }
    for row in list_rows(pool, "Web Form").await? {
        if let Some(form) = WebForm::from_value(&row) {
            routes.push(form.route);
        }
    }
    routes.sort();
    routes.dedup();
    Ok(routes)
}

/// Read every row of `doctype` as the public site principal.
///
/// The CMS catalogues are small and are read to build a sitemap, not to serve
/// caller data; the engine's read scope is bypassed explicitly, the same way
/// the route resolver reads a published page.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn list_rows(pool: &Db, doctype: &str) -> Result<Vec<Value>, Error> {
    let meta = ferris_api::effective_meta(pool, doctype).await?;
    let series = meta
        .as_ref()
        .map(|meta| meta.naming_series.clone())
        .unwrap_or_default();
    let mut context = ferris_document::EngineContext::new(doctype, series).allow_anonymous(true);
    if let Some(meta) = &meta {
        context = context.with_meta(meta);
    }
    let query = ListQuery {
        limit: Some(MAX_ROUTE_ROWS),
        order_by: Some("route asc".to_string()),
        ..Default::default()
    };
    let (rows, _) = ferris_document::DocumentEngine::new(pool.clone())
        .list(&context, &query)
        .await?;
    Ok(rows)
}

fn cached_route(key: &(u64, String)) -> Option<PublicRoute> {
    let cache = ROUTE_CACHE
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    cache
        .get(key)
        .filter(|entry| entry.at.elapsed() < ROUTE_CACHE_TTL)
        .map(|entry| entry.route.clone())
}

fn remember_route(key: (u64, String), route: &PublicRoute) {
    let mut cache = ROUTE_CACHE
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if cache.len() >= ROUTE_CACHE_MAX {
        cache.retain(|_, entry| entry.at.elapsed() < ROUTE_CACHE_TTL);
        if cache.len() >= ROUTE_CACHE_MAX {
            cache.clear();
        }
    }
    cache.insert(
        key,
        CachedRoute {
            route: route.clone(),
            at: Instant::now(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_route_matches_case_insensitively_but_not_by_prefix() {
        assert!(normalized_route_matches("/About/", "/about"));
        assert!(normalized_route_matches("/about", "/about"));
        assert!(!normalized_route_matches("/about-us", "/about"));
        assert!(!normalized_route_matches("/blog", "/about"));
    }

    #[test]
    fn a_stored_route_without_a_slash_names_the_same_page() {
        assert!(normalized_route_matches("about", "/about"));
    }

    /// The documented precedence: a `Web Page` wins over a `Web Form` on the
    /// same route.
    #[tokio::test]
    async fn a_web_page_wins_over_a_web_form_on_the_same_route() {
        crate::doctypes::register_doctypes();
        let db = ferris_db::memory_db().await.unwrap();
        let engine = ferris_document::DocumentEngine::new(db.clone());
        let page_meta = crate::doctypes::web_page_meta();
        let page_ctx =
            ferris_document::EngineContext::new("Web Page", page_meta.naming_series.clone())
                .with_meta(&page_meta)
                .allow_anonymous(true);
        engine
            .create(
                &page_ctx,
                ferris_core::value!({
                    "title": "Page",
                    "route": "portal-precedence",
                    "published": true,
                    "content_type": "HTML",
                    "main_section": "<p>Page</p>"
                }),
            )
            .await
            .expect("the page is stored");
        let form_meta = crate::doctypes::web_form_meta();
        let form_ctx =
            ferris_document::EngineContext::new("Web Form", form_meta.naming_series.clone())
                .with_meta(&form_meta)
                .allow_anonymous(true);
        engine
            .create(
                &form_ctx,
                ferris_core::value!({
                    "title": "Form",
                    "route": "portal-precedence",
                    "doc_type": "Lead",
                    "published": true
                }),
            )
            .await
            .expect("the form is stored");
        let route = resolve_public_route(&db, "/portal-precedence")
            .await
            .expect("the lookup answers");
        assert!(matches!(route, PublicRoute::Page(_)));
    }

    /// The SQL prefilter must not exclude the row the Rust check accepts: a
    /// page authored as `about` is served at `/about`.
    #[tokio::test]
    async fn a_page_saved_without_a_leading_slash_is_resolved() {
        crate::doctypes::register_doctypes();
        let db = ferris_db::memory_db().await.unwrap();
        let meta = crate::doctypes::web_page_meta();
        let engine = ferris_document::DocumentEngine::new(db.clone());
        let ctx = ferris_document::EngineContext::new("Web Page", "")
            .with_meta(&meta)
            .allow_anonymous(true);
        engine
            .create(
                &ctx,
                ferris_core::value!({
                    "title": "About",
                    "route": "portal-about-without-slash",
                    "published": true,
                    "content_type": "HTML",
                    "main_section": "<p>About us</p>"
                }),
            )
            .await
            .expect("the page is stored");
        let route = resolve_public_route(&db, "/portal-about-without-slash")
            .await
            .expect("the lookup answers");
        assert!(
            matches!(route, PublicRoute::Page(_)),
            "a slash-less stored route must resolve at its normalised path"
        );
    }
}
