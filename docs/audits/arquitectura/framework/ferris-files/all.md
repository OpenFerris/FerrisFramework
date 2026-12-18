# ferris-files/all — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/ferris/`. Every
primary finding cites the full `FerrisFramework/...` or `FerrisCore/...` path;
shorthand such as `ferris-files/src/http.rs` in tables and secondary clauses
means `FerrisFramework/ferris-files/src/http.rs`.

## 1. Scope

`ferris-files` is the framework's object-storage vertical: it wraps
`object_store` (local, S3, Azure, GCS, memory), persists a `file_refs` metadata
row per blob, exposes the Desk file API (`/api/files`), a signed public download
(`/files/<id>?expires=&signature=`), a Frappe-compatible private download
(`/private/files/<path>`), and declares one `File` DocType.

Twenty files, 4 625 lines (the manifest matches `wc -l`). Workspace member at
`FerrisFramework/Cargo.toml:16`, outside `default-members` (the heavy set listed
in `AGENTS.md` §2). Two crate features: `module` (declares the DocType) and
`http` (implies `module`; adds the axum adapter,
`FerrisFramework/ferris-files/Cargo.toml:18-32`).

Wiring: `ferris-server` is the only consumer, through its own `files` feature
(`FerrisFramework/ferris-server/Cargo.toml:49,88`, which pulls
`ferris-files` with `features = ["http"]`). The composition root registers two
modules over one shared cell
(`FerrisFramework/ferris-server/src/router/modules.rs:30-38`), and the email
background opens its own store over the same database
(`FerrisFramework/ferris-server/src/background/email/mod.rs:51-52,208-221,326`).
No other crate names `ferris_files` (negative grep in §2).

Verdict on the questions asked:

- **Self-contained world?** Mostly. It owns the storage facade, the tus-free
  upload path, the metadata table, the DocType declaration and both route
  families, and it publishes a `Module`. It is *not* a world in three places:
  the file *concept* has two representations (F1), the storage *config* is
  modelled three times outside the crate (F5), and the composition root
  re-implements the crate's boot (F6).
- **Who owns the storage abstraction?** This crate: `FileStore` over
  `object_store` (`store/file_store.rs:14-21`), with the backend factory in
  `store/backend.rs:10-101`. Core owns the *configuration* shapes
  (`FerrisCore/ferris-core/src/config/models/files.rs:10-31`) and this crate
  owns a second copy of them (§5).
- **Who owns the tus upload path?** Nobody. There is no tus code in either
  workspace — `grep -rn "tus_uploads" --include=*.rs --include=*.toml
  FerrisFramework FerrisCore` returns nothing — and the plain `POST /api/files`
  raw-bytes upload (`http.rs:161-188`) is the only upload path. The directory
  `FerrisFramework/ferris-files/tus_uploads/` still holds 72 orphan `*.part`
  files (untracked, git-ignored at `.gitignore:74-75`), and `AGENTS.md:523`
  still names it (F14).
- **Who owns the DocType declarations?** `doctypes.rs` declares `File`
  (`doctypes.rs:26-60,86-90`); Core declares its workspace and menu entry
  (`FerrisCore/ferris-api/src/workspaces.rs:67-73`). The rows the store writes
  live in `file_refs`, not in `tabFile` (F1).
- **Does it duplicate auth or route mounting the server owns?** It does not
  duplicate the middleware: handlers take `OptionalUser` and the host applies
  auth/CSRF (`FerrisCore/ferris-api/src/module.rs:169-186`). It *does* duplicate
  the error→status classifier (F8), the admin-role list (inside the crate,
  §5), and the route-shape string (F12).

## 2. Published API surface

`lib.rs` re-exports 20 items (`lib.rs:13-22`); two are feature-gated.

| Item | Declared | Consumers (grep) |
|---|---|---|
| `FilesModule` (`private_mount`) | `src/module.rs:19-35` | `ferris-server/src/router/modules.rs:30,36` |
| `PrivateFilesModule` | `src/module.rs:39-41` | `ferris-server/src/router/modules.rs:37` |
| `Module for FilesModule` (`register_doctypes`, `register_methods`, `boot`, `routes`, `public_mount`, `public_routes`, `openapi`) | `src/http.rs:549-652` | registered by the server only when `features.files` (`ferris-server/src/router/modules.rs:29-38`) |
| `Module for PrivateFilesModule` | `src/http/private.rs:132-172` | same registry, second entry |
| `FileStore` (`new`, `open_configured`, `open_shared`, `with_db`, `init`, `with_cdn_url`, `cdn_url`, `public_url`, `privatize_blobstore_files`, `upload`, `download`, `download_range`, `check_readable`, `read_bytes_unchecked`, `delete`, `list`) | `src/store/file_store.rs:14-207`, `src/store/transfer.rs:38-323` | `ferris-server/src/background/email/mod.rs:208,326`; `open_shared`, `privatize_blobstore_files`, `check_readable`, `download_range` have **no** consumer outside the crate (negative grep below) |
| `FileReferenceManager` (`init`, `attach_file`, `detach_file`, `get_attached_files`, `get_files_by_field`, `get_file_ref`, `get_file_ref_by_path`, `get_file_ref_by_name`, `delete_file_ref`, `get_file_versions`, `create_version`, `restore_version`) | `src/reference.rs:51-422` | `ferris-server/src/background/email/mod.rs:220,306` (`get_file_ref`, `get_file_ref_by_name`); the attachment/version half has no caller (§F7) |
| `FileVersion` | `src/reference.rs:426-436` | none outside the crate |
| `AccessContext` (`new`, `admin`, `for_user`) | `src/store/types.rs:115-156` | `ferris-server/src/background/email/mod.rs:326` |
| `StoreConfig`, `S3Config`, `AzureConfig`, `GcsConfig`, `StorageBackend`, `UploadOptions`, `FileUpload`, `FileRef`, `DocRef` | `src/store/types.rs:10-186` | `ferris-server` only through `FileStore`; `DocRef` only inside the crate |
| `SignedDownloads` (`signed_url`, `signed_url_with_ttl`, `fetch`, `store`, `manager`, `signer`) | `src/signed_url/downloads.rs:27-146` | `src/http.rs:496-519` (same crate) |
| `DownloadedFile` | `src/signed_url/downloads.rs:14-19` | `src/http.rs:526-546` |
| `FileUrlSigner` (`new`, `with_tenant`, `tenant`, `from_env`, `is_usable`, `signed_url*`, `verify`, `verify_for`) | `src/signed_url/signer.rs:18-184` | `src/http.rs:667` (`from_env`) |
| `sign_path`, `verify_path`, `FILES_ROUTE_PREFIX` | `src/signed_url/mod.rs:46,129,144` | only `src/signed_url/tests.rs:32-71`; the signer path is what the HTTP layer uses |
| `ImageOptimizer`, `OptimizationOptions`, `OptimizationFormat` | `src/optimizer.rs:10-206` | **none** (negative grep below) |
| `FileReferenceManager` version API + `BatchImageProcessor`, `ResponsiveImage`(Set) | `src/optimizer.rs:209-302` | none |
| `doctype_metas`, `register_doctypes`, `file_meta`, `MODULE` | `src/doctypes.rs:22-90` | `src/http.rs:554-556` (`register_doctypes`) |
| Routes: `GET/POST /api/files`, `GET/DELETE /api/files/{id}` | `src/http.rs:115-120` | Desk SPA `ferris-desk-web/src/lib/files.ts:57-88` |
| Route: `GET /files/{path}?expires&signature` | `src/http.rs:592-602` | docs/CLI clients; no in-tree caller |
| Route: `GET /private/files/{path}` | `src/http/private.rs:30-34` | no in-tree caller |

Negative greps:

```
$ grep -rn "ImageOptimizer\|BatchImageProcessor" --include=*.rs FerrisFramework FerrisCore | grep -v ferris-files/src
(no output)
$ grep -rn "privatize_blobstore_files\|open_shared\|check_readable\|download_range" --include=*.rs FerrisFramework FerrisCore
FerrisFramework/ferris-files/src/store/file_store.rs:118:    pub async fn open_shared() -> Result<Self> {
FerrisFramework/ferris-files/src/store/file_store.rs:192:    pub async fn privatize_blobstore_files(&self) -> Result<u64> {
FerrisFramework/ferris-files/src/store/transfer.rs:110:    pub fn check_readable(&self, file_ref: &FileRef, ctx: &AccessContext) -> Result<()> {
FerrisFramework/ferris-files/src/store/transfer.rs:147:    pub async fn download_range(
$ grep -rn "ferris_files" --include=*.rs --include=*.toml FerrisFramework FerrisCore | grep -v ferris-files/
FerrisFramework/ferris-server/src/background/email/mod.rs:51,52,208,220,326
FerrisFramework/ferris-server/src/router/modules.rs:30
$ grep -rn "tus_uploads" --include=*.rs --include=*.toml FerrisFramework FerrisCore
(no output)
```

## 3. Internal structure map

```
ferris-files/src/                       4 625
├── lib.rs                          22  module list, feature gates, re-exports
├── doctypes.rs                    131  File DocType (one declaration) + 4 tests
├── module.rs                       41  FilesModule/PrivateFilesModule, shared OnceLock cell
├── http.rs                        920  `mod private`; FILES_LIST_METHOD base; /api/files
│                                      handlers; content-type/disposition policy; audit;
│                                      Module impl; boot/wiring; openapi; 220-line a2_tests
├── http/
│   ├── private.rs                 367  PrivateFilesModule impl, /private/files handler,
│   │                                  path normaliser, 5 tests
│   └── tests.rs                    73  signed_download_response only
├── reference.rs                   638  FileReferenceManager (attachments, versions),
│                                      file_versions DDL, 5 tests
├── optimizer.rs                   356  ImageOptimizer, BatchImageProcessor, responsive
│                                      sizes + 3 tests (no caller: F4)
├── signed_url/
│   ├── mod.rs                     155  claims format, sign/verify, constants, `mod` decls
│   ├── signer.rs                  184  FileUrlSigner, tenant, env, TTL
│   ├── downloads.rs               153  SignedDownloads: resolve → verify → read
│   └── tests.rs                   249  signature/expiry/tenant/ACL regressions
└── store/
    ├── mod.rs                      20  child list + re-exports
    ├── types.rs                   186  config/types/ACL context
    ├── backend.rs                 101  object_store factory (local/S3/Azure/GCS/memory)
    ├── file_store.rs              271  lifecycle, config projection, cdn_url, privatize
    ├── transfer.rs                324  upload/download/range/list/delete + validation
    ├── persist.rs                  74  file_refs upsert/delete through UpsertBuilder
    ├── schema.rs                  115  file_refs DDL, row decode, LIKE escape, sha256
    └── tests.rs                   245  store + ACL + upsert tests
```

Layout check: `store/`, `signed_url/` follow the rule (`mod.rs` with children
only). `http.rs` + `http/` is the Rust-2018 mixed pattern: `http.rs` declares
`mod private;` (`http.rs:13`) and `#[cfg(test)] mod tests;` (`http.rs:694`), so
the module has children yet lives half in a file and half in a folder (F2, F3
below). `signed_url/mod.rs` declares children but also holds logic (F15).

## 4. Findings

- **F1 [P0] duplication — "a file stored by the install" has two representations and the advertised one is always empty** — `FerrisFramework/ferris-files/src/doctypes.rs:27`
  Quote: `DoctypeMeta::new("File", MODULE)`
  Problem: the crate declares a `File` DocType with `file_name`, `file_url`, `file_size`, `file_type`, `content_hash`, `uploaded_by`, `attached_to_doctype/name/field` (`doctypes.rs:34-59`), and Core publishes a `file` workspace over it (`FerrisCore/ferris-api/src/workspaces.rs:67-73`, `Item::doctype("File")`). The bytes and metadata are actually stored in `file_refs` (`FerrisFramework/ferris-files/src/store/schema.rs:14`, `pub const FILE_REFS: &str = "file_refs";`), which is not a DocType, is never written by the document engine, and has different field names (`filename`, `path`, `size`, `checksum`, `attached_to` JSON). Nothing in either workspace creates a `File` document: `grep -rn "\"File\"" --include=*.rs FerrisCore/ferris-api/src FerrisCore/ferris-schema/src` returns only the workspace, the reserved-name list and the fieldtype. So the Desk's File list/form is an empty table next to a populated `file_refs`.
  Why: this is the crate's central concept with two sources of truth. Every new attribute (CDN URL, retention, virus scan) has to be added twice and the two will drift; the generic DocType surface (list, form, permissions, import/export, tours) promises a registry the storage never fills. The `doctypes.rs` header claims "who links is not who declares" (`doctypes.rs:4-6`), but the linked rows do not exist.
  Fix: pick one model. Either (a) `FileStore` writes the `File` DocType through the document engine and `file_refs` disappears, or (b) delete `File` from `doctypes.rs` and move the `file` workspace out of Core, exposing the store through its own API only. See §6/§7.

- **F2 [P1] fragmentation — `http.rs` is a 920-line god file that also holds the module contract** — `FerrisFramework/ferris-files/src/http.rs:549`
  Quote: `impl ferris_api::Module for crate::module::FilesModule {`
  Problem: one file holds the raw-body handlers (`:127-188`, `:218-245`, `:338-365`), the content-type/disposition hardening policy (`:247-329`), the header/percent helpers (`:417-464`), the error→status mapper (`:466-477`), the signed-URL handler (`:496-546`), the `Module` impl with `openapi` (`:549-652`), the boot/wiring that opens store+manager (`:663-691`) and a 220-line `a2_tests` module (`:701-920`). Five unrelated reasons to change, one review unit, and the module contract lives in the HTTP adapter rather than in `module.rs`.
  Why: the target makes a 600+ line file with several concerns a folder (§1.4/§2), and the `Module` impl is the crate's seam — a reader looking for "what does this vertical publish" must read a 920-line adapter.
  Fix: see §6 — `http/mod.rs` (router table + glue), `http/desk.rs`, `http/signed.rs`, `http/private.rs`, `http/response.rs`, and move both `Module` impls to `module.rs`.

- **F3 [P1] duplication — the signed public download bypasses the Content-Type/`disposition` policy the Desk download enforces** — `FerrisFramework/ferris-files/src/http.rs:533`
  Quote: `.header(header::CONTENT_TYPE, file.content_type)`
  Problem: `download_response` restricts the echoed type to `SERVABLE_TYPES` and forces `attachment` for everything but four inert images, with `nosniff` and `no-store` (`http.rs:251-329`). `signed_download_response` instead echoes the stored type verbatim, sets `Content-Disposition: inline` unconditionally and adds no `nosniff`/cache headers (`http.rs:526-546`). Both serve bytes from the same origin and the same store; uploads accept any type unless `allowed_extensions` is configured (`store/transfer.rs:296-320` checks only that declared `image/*` really is an image).
  Why: the same blob has two different safety policies depending on the URL shape, and the weaker one is the one an external client uses. A stored `text/html` or `image/svg+xml` — the exact types `http.rs:247-255` says must never be interpreted in the Desk origin — is served `inline` by `/files/<id>`. That is one concept (how a stored blob may be rendered) with two owners, and the divergence is silent.
  Fix: move the decision into one helper (`response_for(file, bytes, reason)`) and have both routes call it; a signed URL for a non-servable type must be an attachment or a 415.

- **F4 [P1] dead-code/contract-drift — the image-optimization subsystem has no caller and its config knobs are inert** — `FerrisFramework/ferris-files/src/store/transfer.rs:273`
  Quote: `fn validate_file(&self, file: &FileUpload, _options: &UploadOptions) -> Result<()> {`
  Problem: `UploadOptions.optimize` is declared (`store/types.rs:171`), defaulted to `true` (`:181`) and set to `false` by the Desk (`http.rs:199`), but never read: the `_options` parameter is the only place the upload path could see it. `ImageOptimizer`, `BatchImageProcessor`, `OptimizationOptions`, `OptimizationFormat` and `ResponsiveImageSet` (`optimizer.rs:10-302`) have no consumer outside their own tests (negative grep in §2). `[files].image_optimization` / `image_quality` are copied into `StoreConfig` (`store/file_store.rs:60-61`) and read by nothing.
  Why: 356 lines and three public config fields promise a feature the pipeline does not implement, while `test the files config drives the local root and limits` asserts only the projection (`store/file_store.rs:219-245`), so the suite certifies a wiring that never runs. This is the "no dead public surface" contract broken at subsystem scale.
  Fix: either call the optimizer from `upload` when `options.optimize && config.image_optimization` (and test a real resize) or delete `optimizer.rs`, the `optimize` field and the two config keys in the same change.

- **F5 [P1] duplication — the storage configuration is modelled three times with two hand-written converters** — `FerrisFramework/ferris-files/src/store/file_store.rs:31`
  Quote: `pub fn store_config_from_files(files: &FilesConfig) -> StoreConfig {`
  Problem: Core owns `FilesConfig`, `StorageBackend`, `S3Config`, `AzureConfig`, `GcsConfig` (`FerrisCore/ferris-core/src/config/models/files.rs:10-72`); this crate declares a second `StorageBackend`, `S3Config`, `AzureConfig`, `GcsConfig` and `StoreConfig` (`store/types.rs:10-72`); the CLI declares a third `FilesConfig` that mirrors Core's with `local_path: String` and converts with `to_core` (`FerrisFramework/ferris-cli/src/config/files.rs:8-56`). `store_config_from_files` is the second hand-written mapping (`file_store.rs:31-63`), field by field, including a `match` over the two enums.
  Why: one concept, three shapes and two converters. Adding a backend field (for example S3 `force_path_style`, which already exists in Core and is only forwarded by hand at `file_store.rs:47`) means editing three structs, two conversions and the round-trip tests. The `match` at `:33-39` is exhaustive today, so a new variant is a compile error — the *values* are not.
  Fix: one config type in Core plus `impl From<&FilesConfig> for StoreConfig` living next to the store, or drop `StoreConfig` entirely and let the backend factory read `FilesConfig`. Delete the CLI mirror by deserialising `ferris_core::FilesConfig` directly.

- **F6 [P1] layering — the composition root rebuilds the crate's boot instead of using a published handle** — `FerrisFramework/ferris-server/src/background/email/mod.rs:208`
  Quote: `let store = match ferris_files::FileStore::open_configured(&settings.config.files).await {`
  Problem: `FilesModule::boot` already opens the store, runs `store.init()` and `manager.init()` and stores one `Arc<SignedDownloads>` (`http.rs:663-691`). The server independently repeats the same four steps for email attachments (`ferris-server/src/background/email/mod.rs:203-223`), reaching into `FileStore::open_configured`, `with_db`, `init`, `FileReferenceManager::new().with_store()`, `init`.
  Why: two boot paths over the same root and the same `file_refs` table, with two independent failure policies (module: mute the routes; email: disable attachments) and two objects that must stay configured alike (`cdn_url`, limits, backend). The target architecture puts initialization in the vertical and gives the composition root a seam (§1.2 of the audit README); here the server is re-deriving the vertical's internal wiring, which is the definition of a reach-in even though the symbols are `pub`.
  Fix: `FilesModule` publishes `files_service()` (or a `FilesHandle` in `ServiceContext`) after `boot`; email takes that handle. The crate keeps one `init` sequence.

- **F7 [P2] dead-code — attachment bookkeeping and the `file_versions` table have no writer or reader outside tests** — `FerrisFramework/ferris-files/src/reference.rs:97`
  Quote: `// Verify document exists (would check document store)`
  Problem: `attach_file`, `detach_file`, `get_attached_files`, `get_files_by_field`, `get_file_versions`, `create_version` and `restore_version` (`reference.rs:85-421`) have no consumer outside the crate; `file_versions` DDL is created on boot (`reference.rs:18-30,68-82`) and stays empty; `attached_to` is only populated by tests and by `UploadOptions.attached_to`, which the Desk always leaves empty (`http.rs:201`). The delete path also logs and swallows the object-store failure (`reference.rs:314-318`) while `FileStore::delete` propagates it (`store/transfer.rs:209-221`) — two error policies for one deletion.
  Why: a published manager with an unimplemented comment where the document check belongs is a promise that attachments are linked to documents, when in practice the `File` DocType's `attached_to_*` fields (F1) and the `file_refs.attached_to` JSON are both unmaintained. The 409 guard in `http.rs:361` therefore never fires.
  Fix: decide whether attachments are part of the product. If yes, wire the document engine's write path to `attach_file`/`detach_file` and implement the existence check; if not, delete the half and the table.

- **F8 [P2] error-handling — the vertical re-implements the API error classifier with different statuses and a different body** — `FerrisFramework/ferris-files/src/http.rs:466`
  Quote: `fn failure(error: &ferris_core::Error) -> Response {`
  Problem: Core centralises `Error` → `(StatusCode, ApiError)` in `FerrisCore/ferris-api/src/router/error.rs:1-100`, including 401 cache headers, server-error redaction and one `label` vocabulary. `failure` maps `Auth`/`Authz` → 403, `Validation` → 400, `TooLarge` → 413, `InvalidType` → 400, everything else → 500 (`http.rs:466-477`) and returns the raw `error.to_string()` as a plain-text body, including for 5xx.
  Why: the same error class produces a different body and status depending on whether it comes from a vertical route or an API route, and a storage failure can leak a path or a backend message to the client. AGENTS §2/§9 requires the Core taxonomy to own the wire mapping.
  Fix: return `ferris_core::Result<Response>` from the handlers and let the shared `IntoResponse`/error layer render it; where a vertical-specific status is needed (413, 409), express it as a typed `Error` variant, not a local `match`.

- **F9 [P2] contract-drift — `boot` never fails, and gates on a feature the registry already gated** — `FerrisFramework/ferris-files/src/http.rs:559`
  Quote: `if !ctx.features.files {`
  Problem: `FilesModule::boot` returns `Ok(())` in every path: the feature check at `:559`, the double-boot warning at `:563-565`, and `build_signed_downloads` swallowing a store-open or schema failure into `None` with a `warn!` (`http.rs:673-689`). The `Module` contract says boot failure is fatal (`FerrisCore/ferris-api/src/module.rs:192-200`, "A failure is fatal: a role the operator asked for must start or the server must not serve a process that claims to have it"), and the server already gates registration on `features.files` (`ferris-server/src/router/modules.rs:29`).
  Why: an install that asked for `files` and cannot open its store serves a process whose `/api/files` routes are silently absent, which the README calls "the honest projection" only when the feature is *off*. The redundant gate hides which layer owns the decision.
  Fix: keep the registry gate, drop the `boot` gate, and fail `boot` with the storage error (the signed-URL half can still degrade: an empty secret is not a failure).

- **F10 [P2] contract-drift — one feature, two `Module` impls, and a public type that implements nothing under `--features module`** — `FerrisFramework/ferris-files/src/lib.rs:13`
  Quote: `#[cfg(feature = "module")]`
  Problem: `lib.rs:13-14` exports `FilesModule`/`PrivateFilesModule` under `module`, but the only `impl Module for FilesModule` is behind `http` (`http.rs:549`), and so is `register_doctypes` (`http.rs:554-556`). A `--features module` build therefore exports two types that cannot be registered — the "declarative native module" feature cannot actually be used as a module. `PrivateFilesModule` exists only to obtain a second public prefix for one feature (`module.rs:7-11`).
  Why: the feature split promises "DocType only, no adapter" and delivers "DocType only if you also take the adapter"; a consumer cannot tell from the manifest. The two impls also split the module's contract across two files.
  Fix: put `Module` impls in `module.rs` (the DocType registration is feature-independent), keep `http` for the `routes`/`public_routes` bodies only, or collapse the features into one. If `/private` is not genuinely another vertical, extend the contract to allow several prefixes instead of instantiating a second module.

- **F11 [P2] error-handling — `expect` on a request path** — `FerrisFramework/ferris-files/src/http.rs:414`
  Quote: `.expect("a file row is JSON")`
  Problem: `file_json` builds a `serde_json::Value` from a `json!` literal whose fields come from the stored row, then `from_value(...).expect(...)`. It is reached from `list` (`:92`), `upload` (`:185`) and, through `FILES_LIST_METHOD`, from an overridable method chain.
  Why: AGENTS §9 forbids new `unwrap`/`expect` on request paths; "cannot fail today" is not a property the signature states, and this file is also the one that would gain fields (F1) whose serialization could change.
  Fix: return `JsonValue::Object(...)` directly, or propagate through the existing `Result` with `Error::Serialization`.

- **F12 [P2] coupling — the attachment URL shape is spelled in three places** — `FerrisFramework/ferris-files/src/store/file_store.rs:158`
  Quote: `let path = format!("/api/files/{file_id}");`
  Problem: the store owns the shape, the server parses the same string back (`ferris-server/src/background/email/mod.rs:236-240`, `clean.find("/api/files/")`), and the Desk repeats it (`ferris-desk-web/src/lib/files.ts:88`, `ferris-server/src/background/email/tests.rs:501-503`).
  Why: a route the module mounts (`http.rs:117`) is serialized by the storage layer and re-parsed by a background service; changing the mount breaks string parsing with no compile error. The store should not know an HTTP path at all.
  Fix: `public_url` should return the id-bearing URL the API documents from one constant shared with the router (or return `id` and let the caller build the URL); parse attachment references with a typed `FileRef`, not a substring.

- **F13 [P2] test-gap — the handler and method-override seams are untested** — `FerrisFramework/ferris-files/src/http.rs:115`
  Problem: `http/tests.rs:1-73` covers only `signed_download_response`; `a2_tests` covers policy helpers and the store (`http.rs:701-920`). Nothing exercises `router()`, the `list` adapter over `FILES_LIST_METHOD` (the documented app-override seam, `http.rs:41-50,145`), `upload`'s header/percent-decode path, or `remove`'s 409. No test covers the body-size interaction either: `/api/files` takes `body: Bytes` (`http.rs:165`) and the workspace never calls `DefaultBodyLimit` (`grep -rn "DefaultBodyLimit" FerrisFramework FerrisCore` → no output), so the extractor's default 2 MiB cap applies even when `[files].max_file_size_mb` is 50 or `server.body_limit_mb` is larger.
  Why: the override seam is the crate's only extension point and the upload limits are the operator-facing contract; both are asserted only by construction. (The body-limit claim is static — no server was run.)
  Fix: a router test with `ModuleState` for list/upload/delete, one test that an app override of `files.list` is called, and one that a configured `max_file_size_mb` above 2 MiB actually reaches the store (or `DefaultBodyLimit::disable()` on the route).

- **F14 [P3] docs-drift — stale comments and a stale contract line** — `FerrisFramework/ferris-files/src/store/mod.rs:2`
  Problem: `// Simplified version for compilation` tops a module that is the crate's core; `http.rs:113` is an orphan `/// The Desk's file routes.` immediately followed by a second doc line; `AGENTS.md:523` still lists `ferris-files/tus_uploads/` although no code writes it (72 orphan `.part` files, git-ignored at `.gitignore:74-75`).
  Why: the audit contract (README §1.5) treats a contract that is wrong as a finding; a future reader will look for a tus implementation that does not exist.
  Fix: delete the comments and the `tus_uploads/` clause, or state "remnants of a retired tus experiment".

- **F15 [P3] fragmentation — `signed_url/mod.rs` holds logic, not only its children** — `FerrisFramework/ferris-files/src/signed_url/mod.rs:71`
  Problem: `SignedClaims`, `sign_claims`, `verify_claims`, `normalize_file_id` and the constants (`:55-155`) live in `mod.rs` next to `mod downloads; mod signer; mod tests;` (`:31-34`).
  Why: README §2 says `mod.rs` declares children and the public surface; logic in the folder's index hides the signer's claim format from a reader scanning files.
  Fix: move claims/sign/verify into `signed_url/claims.rs`; `mod.rs` keeps re-exports.

## 5. Duplication and overlapping ownership

- **File metadata:** `ferris-files/src/doctypes.rs:26-60` owns the `File` DocType
  (and Core owns its workspace, `FerrisCore/ferris-api/src/workspaces.rs:67-73`);
  `ferris-files/src/store/schema.rs:26-42` owns `file_refs` and is what
  `upload`/`list`/`download` actually read and write. Two models, one concept
  (F1).
- **Storage config:** Core `FerrisCore/ferris-core/src/config/models/files.rs:10-72`
  vs `ferris-files/src/store/types.rs:10-72` vs the CLI mirror
  `ferris-cli/src/config/files.rs:8-56`; converters at
  `store/file_store.rs:31-63` and `ferris-cli/src/config/files.rs:39-56` (F5).
- **Store boot:** `ferris-files/src/http.rs:663-691` and
  `ferris-server/src/background/email/mod.rs:203-223` both open, migrate and
  wire a `FileStore` + `FileReferenceManager` (F6).
- **Admin bypass:** `store/types.rs:122-125` (`FILE_ADMIN_ROLES`, using
  `ferris_core::permissions::SYSTEM_MANAGER_ROLE`) vs `http.rs:210-212`
  (`has_any_role(&["Administrator", "System Manager"])`, literal strings). Same
  policy, two spellings; a role rename silently changes one of them.
- **Blob rendering policy:** `http.rs:251-329` (`SERVABLE_TYPES`, `nosniff`,
  `no-store`, `attachment`) vs `http.rs:526-546` (echo type, `inline`) (F3).
- **Error → status:** `http.rs:466-477` vs
  `FerrisCore/ferris-api/src/router/error.rs:1-100` (F8).
- **Route shape:** `store/file_store.rs:157-163` writes `/api/files/{id}`;
  `ferris-server/src/background/email/mod.rs:230-241` parses it;
  `ferris-desk-web/src/lib/files.ts:88` rebuilds it (F12).
- **DocType vs workspace ownership:** `doctypes.rs:4-9` says "who links is not
  who declares", but the workspace declaration — the link — is in Core
  (`FerrisCore/ferris-api/src/workspaces.rs:60-73`) and `Module::register_workspaces`
  (`FerrisCore/ferris-api/src/module.rs:156-159`) is unused here. Core must know
  that `ferris-files` exists, which is the reverse of the dependency rule.

## 6. Proposed target structure

```
ferris-files/src/
├── lib.rs                 re-exports only; `#![forbid(unsafe_code)]`
├── doctypes.rs            File DocType — or deleted with the workspace moved out of Core (F1)
├── module.rs              BOTH `Module` impls, the shared service cell, `FilesHandle`,
│                          `register_doctypes`, `register_methods`, `boot`; `http` only
│                          supplies the router bodies (F2, F10)
├── http/
│   ├── mod.rs             router table: `/api/files`, `/files`, `/private/files`
│   ├── desk.rs            list/upload/download/remove + `files.list` base
│   ├── signed.rs          `/files/{path}`
│   ├── private.rs         `/private/files/{path}`
│   ├── response.rs        ONE content-type/disposition/cache policy (F3, F8)
│   └── tests.rs
├── reference/
│   ├── mod.rs             FileReferenceManager public surface
│   └── versions.rs        file_versions (only if F7 is kept)
├── store/
│   ├── mod.rs
│   ├── config.rs          `StoreConfig`/`impl From<&FilesConfig>`; no second enums (F5)
│   ├── backend.rs
│   ├── file_store.rs
│   ├── transfer.rs
│   ├── persist.rs
│   ├── schema.rs
│   └── tests.rs
├── signed_url/
│   ├── mod.rs             children + re-exports only (F15)
│   ├── claims.rs          claim format, sign, verify
│   ├── signer.rs
│   ├── downloads.rs
│   └── tests.rs
└── optimizer.rs           only if `upload` calls it (F4)
```

Visibility: `store::schema` items become `pub(crate)` with a local
`#[allow(clippy::redundant_pub_crate)]` at the re-export, deleting the
"declared `pub` on purpose" workaround (`store/schema.rs:10-14`). `lib.rs` stops
exporting `sign_path`/`verify_path` (no consumer), the dead `FileStore` methods
(`open_shared`, `privatize_blobstore_files`, `check_readable`, `download_range`)
and the whole `optimizer` surface unless F4 is resolved the other way.

## 7. Risks and open questions

- **F1 cannot be decided here.** Making `File` a real DocType means the document
  engine owns blob writes (versioning, permissions, naming) and the store
  becomes an adapter; deleting it means Core's `file` workspace and the Desk's
  `File` navigation must move or disappear. Both touch `ferris-api`, the Desk
  and this crate — a 3-crate change, which is why it is P0.
- **The `module` feature has no real consumer** (F10). Confirm whether it exists
  for metadata-only installs; if nothing ever enables it, delete it rather than
  keeping a half-implemented split.
- **Attachments and versions (F7)** may be planned against the email vertical
  (`ferris-server/src/background/email/mod.rs:306` resolves names but never
  attaches). Confirm the roadmap before deleting.
- **Body limit ownership (F13)**: whether `/api/files` should bypass
  `DefaultBodyLimit` or whether the operator's `body_limit_mb` must exceed the
  file cap is a server decision; a crate-local `DefaultBodyLimit::max` would
  contradict the global setting.
- **Not verified:** nothing was compiled or executed (`AGENTS.md` §7 forbids
  builds in this phase), so the axum 2 MiB extractor default and the practical
  reach of F3 through `/files` are static claims.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/optimizer.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/reference.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/http/private.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/http/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/signed_url/downloads.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/signed_url/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/signed_url/signer.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/signed_url/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/backend.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/file_store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/persist.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/schema.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/transfer.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-files/src/store/types.rs
