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
use std::sync::{Arc, RwLock};
use std::time::SystemTime;

use axum::{
    http::{HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use tower::ServiceExt;
use tower_http::services::ServeDir;
use tracing::{info, warn};

/// The `index.html` and the mtime it was read from.
struct IndexState {
    html: Arc<str>,
    modified: Option<SystemTime>,
}

/// The resolved SPA: its directory and the `index.html` every client route gets.
#[derive(Clone)]
pub(crate) struct DeskAssets {
    dir: Arc<PathBuf>,
    index: Arc<RwLock<IndexState>>,
}

impl DeskAssets {
    /// Resolve and load the bundle, or `None` when no `index.html` was found.
    ///
    /// The index is cached with the mtime it was read from and re-read only
    /// when that mtime changes: a rebuilt Desk bundle is picked up without
    /// restarting the server, while the common navigation pays one cheap stat
    /// instead of a disk read. The index itself stays `no-cache` because the
    /// asset names it references are content-hashed.
    pub(crate) fn load() -> Option<Self> {
        let dir = resolve_dir()?;
        let index_path = dir.join("index.html");
        let modified = std::fs::metadata(&index_path)
            .and_then(|metadata| metadata.modified())
            .ok();
        match std::fs::read_to_string(&index_path) {
            Ok(index) => {
                info!(dir = %dir.display(), "Desk SPA bundle found");
                Some(Self {
                    dir: Arc::new(dir),
                    index: Arc::new(RwLock::new(IndexState {
                        html: Arc::from(index),
                        modified,
                    })),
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

    /// The current `index.html`, reloading it when the file on disk changed
    /// since the last read (a Desk rebuild while the server is running).
    fn current_index(&self) -> Arc<str> {
        let path = self.dir.join("index.html");
        let modified = std::fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .ok();
        {
            let state = self.index.read().unwrap_or_else(|err| err.into_inner());
            if state.modified == modified {
                return Arc::clone(&state.html);
            }
        }
        let Ok(html) = std::fs::read_to_string(&path) else {
            let state = self.index.read().unwrap_or_else(|err| err.into_inner());
            return Arc::clone(&state.html);
        };
        let html: Arc<str> = Arc::from(html);
        let mut state = self.index.write().unwrap_or_else(|err| err.into_inner());
        // Another request may have refreshed it while this one read the file.
        if state.modified == modified {
            return Arc::clone(&state.html);
        }
        state.html = Arc::clone(&html);
        state.modified = modified;
        html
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
            self.current_index().to_string(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::time::Duration;

    /// A rebuilt bundle is picked up without restarting the server: the cached
    /// index is replaced when the file's mtime changes.
    #[test]
    fn reloads_the_index_when_the_file_changes() {
        let dir = std::env::temp_dir().join(format!(
            "ferris-desk-index-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("index.html");
        std::fs::write(&path, "<html>v1</html>").expect("first index");
        let modified = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        let assets = DeskAssets {
            dir: Arc::new(dir.clone()),
            index: Arc::new(RwLock::new(IndexState {
                html: Arc::from("<html>v1</html>"),
                modified,
            })),
        };
        assert_eq!(&*assets.current_index(), "<html>v1</html>");

        std::fs::write(&path, "<html>v2</html>").expect("second index");
        let file = OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("index file");
        file.set_modified(SystemTime::now() + Duration::from_secs(5))
            .expect("bump mtime");
        assert_eq!(&*assets.current_index(), "<html>v2</html>");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
