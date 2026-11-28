//! The built Solid Desk (a client-rendered SPA) mounted by the `web` role.
//!
//! ADR 0002 retires the Leptos server-side render: the Desk is a static bundle
//! (`ferris-desk-web/dist`: `index.html`, hashed `assets/` and the per-feature
//! `pkg/*.wasm`) that the browser boots and drives against `/api`. The server
//! therefore serves files and **one** HTML entry point, and never renders a
//! document route itself.
//!
//! Where the bundle lives:
//!
//! 1. `FERRIS_DESK_DIR` (packaged deployments, CI);
//! 2. `./desk` (the layout `ferris serve`/`deploy` publishes);
//! 3. the framework checkout's `ferris-desk-web/dist` (compile-time sibling,
//!    which is what `ferris dev` and `cargo run` use);
//! 4. `FERRIS_HOME` / `FERRIS_DATA_DIR` + `ferris-desk-web/dist`.
//!
//! A missing bundle is a boot warning, not a crash: the API keeps answering and
//! every browser route explains what to build. Serving a stale/absent SPA must
//! never take the API down with it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::{
    http::{HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use tower::ServiceExt;
use tower_http::services::ServeDir;
use tracing::{info, warn};

/// The resolved SPA: its directory and the `index.html` every client route gets.
#[derive(Clone)]
pub(crate) struct DeskAssets {
    dir: Arc<PathBuf>,
    index: Arc<str>,
}

impl DeskAssets {
    /// Resolve and load the bundle, or `None` when no `index.html` was found.
    ///
    /// The index is read once: it is small, it must never be cached (the asset
    /// names it references are content-hashed), and re-reading it per request
    /// would put a disk read in front of every Desk navigation.
    pub(crate) fn load() -> Option<Self> {
        let dir = resolve_dir()?;
        match std::fs::read_to_string(dir.join("index.html")) {
            Ok(index) => {
                info!(dir = %dir.display(), "Desk SPA bundle found");
                Some(Self {
                    dir: Arc::new(dir),
                    index: Arc::from(index),
                })
            }
            Err(error) => {
                warn!(
                    dir = %dir.display(),
                    %error,
                    "Desk SPA directory has no readable index.html"
                );
                None
            }
        }
    }

    /// Serve `request` from the bundle: an existing file wins, everything else
    /// is the SPA entry point so the client router can resolve the route.
    pub(crate) async fn serve(&self, request: axum::extract::Request) -> Response {
        if !matches!(*request.method(), Method::GET | Method::HEAD) {
            return (
                StatusCode::METHOD_NOT_ALLOWED,
                [(header::ALLOW, "GET, HEAD")],
                "Method Not Allowed",
            )
                .into_response();
        }
        // `ServeDir` owns the path-traversal and MIME rules; the request keeps
        // its URI, and the file it misses falls through to the index.
        let path = request.uri().path().to_owned();
        let hashed = path.starts_with("/assets/") || path.starts_with("/pkg/");
        let service = ServeDir::new(self.dir.as_ref());
        let asset = request
            .uri()
            .path()
            .rsplit('/')
            .next()
            .is_some_and(|last| last.contains('.'));
        match service.oneshot(request).await {
            Ok(response) if response.status() != StatusCode::NOT_FOUND => {
                let mut response = response.map(axum::body::Body::new);
                if hashed {
                    // Vite writes a content hash into every asset and wasm file
                    // name, so the name is the version. A year is the cache
                    // contract the index's `no-cache` relies on.
                    response.headers_mut().insert(
                        header::CACHE_CONTROL,
                        HeaderValue::from_static("public, max-age=31536000, immutable"),
                    );
                }
                response
            }
            // A missing file is a 404, not the HTML shell: returning index.html
            // for a missing `.js`/`.wasm` makes the browser parse HTML as a
            // module and hides the real deploy problem.
            _ if asset => (
                StatusCode::NOT_FOUND,
                [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
                "Not Found",
            )
                .into_response(),
            _ => self.index_response(),
        }
    }

    /// The SPA entry point. `no-cache` is deliberate: the HTML names hashed
    /// assets, so a stale copy after a deploy would request files that no
    /// longer exist.
    fn index_response(&self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            self.index.to_string(),
        )
            .into_response()
    }
}

/// The one `index.html` the client boots from.
fn resolve_dir() -> Option<PathBuf> {
    let usable = |dir: &Path| dir.join("index.html").is_file();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(dir) = std::env::var_os("FERRIS_DESK_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    candidates.push(PathBuf::from("desk"));
    candidates.push(PathBuf::from("ferris-desk-web/dist"));
    for variable in ["FERRIS_HOME", "FERRIS_DATA_DIR"] {
        if let Some(root) = std::env::var_os(variable) {
            candidates.push(PathBuf::from(root).join("ferris-desk-web/dist"));
        }
    }
    // The workspace fallback: only meaningful for a binary built from this
    // checkout (dev, tests, `cargo run`), exactly like the WIT lookup.
    if let Some(root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(root.join("ferris-desk-web/dist"));
    }
    candidates.into_iter().find(|dir| usable(dir))
}
