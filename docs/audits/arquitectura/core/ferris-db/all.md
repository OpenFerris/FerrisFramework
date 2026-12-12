# ferris-db — architecture audit

## 1. Scope

`ferris-db` is the database boundary of Ferris: pool construction, the concrete
driver union, `?`→`$n` placeholder rendering, portable SQL/DDL builders (upsert,
`CREATE TABLE`, indexes, `ADD COLUMN`), the execution surface (`Db`, `Tx`,
`Stmt`, `Affected`), dialect-tolerant row decoding, the `sqlx::Error` classifier
and the migration runner/bookkeeping table. It is a member of the `FerrisCore`
workspace (`FerrisCore/ferris-db`), edition 2024, workspace version, and its only
dependencies are `ferris-core`, `sqlx`, `tokio`, `rust_decimal`, `serde_json`,
`sha2` and `tracing`.

- Files in scope: **22** (18 under `src/`, 4 under `tests/`).
- LOC in scope: **6020**.
- Dependants: 17 crates (18 manifests including the workspace) — `ferris-api`,
  `ferris-auth`, `ferris-document`, `ferris-schema` in Core; `ferris-server`,
  `ferris-cli`, `ferris-wasm`, `ferris-appd`, `ferris-jobs`, `ferris-scheduler`,
  `ferris-files`, `ferris-email`, `ferris-print`, `ferris-report`,
  `ferris-integrations`, `ferris-realtime`, `ferris-website` in Framework.
- `sqlx` appears in exactly one member manifest (`FerrisCore/ferris-db/Cargo.toml:18`);
  `grep -rn 'sqlx::' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'`
  returns **nothing**. No other crate owns a connection or executes SQL.

**Verdict on the four questions**

| Question | Answer |
|---|---|
| Single owner of SQL execution? | **Yes.** Only `Db`/`Tx` methods run statements; `sqlx::` is confined to this crate. |
| Single owner of connections? | **Nearly.** One manifest, but four public opening paths and two public pool wrappers make the stated invariant unenforced (F6, F7). |
| Single owner of dialect? | **No.** `Dialect` owns quoting/placeholder rendering, but the per-backend SQL spelling is re-implemented in five other crates (F1, P0). |
| Single owner of `Db` identity? | **Yes.** `Db::id()` is the one per-handle key, consumed by six crates; the caveat is that it is per *handle*, not per database (F12). |
| Leaks `sqlx` through the public API? | **Yes**, through four public entry points: `DbPool`, `DbRow`/`Row::new`, `error::*`, `row::optional`, plus the generic bounds of `Db::fetch_scalar` (F3). |
| Is `exec.rs` (771 lines) a god file? | **Yes**: `Stmt`, `Affected`, `Db`, two process caches, five execution methods, six schema helpers, pinned-session plumbing, duplicate-error sniffing and a SHA-256 helper (F2). |
| Do callers build SQL because an API is missing? | **Yes, in two ways**: `Tx` cannot answer catalogue/schema questions, so `ferris-document` copies `Db::table_exists`'s three dialect queries verbatim (F4); and `Dialect` exposes flags rather than SQL fragments, so callers spell `ILIKE`, `SKIP LOCKED`, datetime casts and full-text SQL themselves (F1). |

## 2. Published API surface

`lib.rs` publishes seven modules and a flat re-export list:

```
pub mod dialect; pub mod error; pub mod exec; pub mod migration;
pub mod pool; pub mod row; pub mod sql;   mod driver;
pub use dialect::Dialect;            pub use driver::DbPool;
pub use error::map as map_error;     pub use exec::{Affected, Db, Stmt, Tx, doctype_of, is_slow};
pub use migration::{ChecksumMismatch, Migration, MigrationResult, MigrationRunner, calculate_checksum};
pub use pool::{create_pool, database_url, effective_max_connections, memory_db, open_unmanaged, validate as validate_pool};
pub use row::{DbRow, Row};           pub use sql::{Column, Ident, Upsert, UpsertBuilder, UpsertSet};
```

Consumers, by symbol (found with `grep -rn`, representative call sites):

| Symbol | Consumed by |
|---|---|
| `Db` | every dependant; e.g. `FerrisCore/ferris-document/src/engine/read.rs:8`, `FerrisFramework/ferris-jobs/src/store/jobs.rs:55` |
| `Stmt` | every dependant that executes; e.g. `FerrisCore/ferris-auth/src/login/session_store.rs:220`, `FerrisFramework/ferris-jobs/src/store/jobs.rs:239` |
| `Dialect` | `ferris-schema/src/search.rs:28`, `ferris-schema/src/migration/runner.rs:11`, `ferris-document/src/engine/support/sink.rs:15`, `ferris-jobs/src/store/jobs.rs:237`, `ferris-auth/src/user_store/login_support.rs:261` |
| `sql::Column`/`Ident`/`Upsert*` | `ferris-schema/src/customization/mod.rs:405`, `ferris-document/src/sharing.rs:235`, `ferris-files/src/store/persist.rs:35`, `ferris-server/src/pki.rs:261` |
| `create_pool` / `Db::connect` | `ferris-server/src/server/run.rs:108`, `ferris-cli/src/commands/migrate.rs:19`, three live tests |
| `Row` / `Affected` | `Row` in every reader (e.g. `ferris-files/src/store/schema.rs:58`); `Affected::rows` at 10 call sites (e.g. `ferris-auth/src/user_store/mod.rs:618`) |
| `Db::id` (21 sites) | `ferris-document/src/engine/read.rs:46`, `ferris-schema/src/registry/stored.rs:503`, `ferris-server/src/observability/logs.rs:203`, `ferris-website/src/website/portal.rs:83`, `ferris-integrations/src/runtime/hooks.rs:236` |
| `Migration`/`MigrationRunner` | `ferris-schema/src/migration/runner.rs:11` (composed, see §5) |
| `ensure_json_index` | **no production caller** (see F5) |

**`sqlx` in the published surface (F3).** These public items name `sqlx` types:

- `DbPool` — `pub enum DbPool { Sqlite(sqlx::SqlitePool), Postgres(sqlx::PgPool), MySql(sqlx::MySqlPool) }` (`driver.rs:35-39`), re-exported at `lib.rs:47`, and reachable through `Db::pool()`/`Db::into_pool()`.
- `DbRow` — `pub enum DbRow { Sqlite(SqliteRow), Postgres(PgRow), MySql(MySqlRow) }` (`row.rs:28-32`), re-exported at `lib.rs:57`; `pub fn Row::new(inner: DbRow)` (`row.rs:151`).
- `error` — `classify(&sqlx::Error)`, `map(sqlx::Error)`, `is_unique_violation`, `is_connection_error`, `is_retryable_transaction`, `is_row_not_found` (`error.rs:30,54,59,64,85,96`).
- `row::optional<T>(Result<Option<T>, sqlx::Error>)` (`row.rs:434`).
- `Db::fetch_scalar<T>` — the `where` clause requires `Decode/Type` for `Sqlite`, `Postgres` and `MySql` (`exec.rs:425-432`), so the only scalar reader is defined in sqlx vocabulary.

The module doc states the opposite promise, which is the substance of F3.

## 3. Internal structure map

```
FerrisCore/ferris-db/
  src/
    lib.rs                    58   module list + re-exports
    dialect.rs               301   Dialect enum, capability flags, quoting, `?`→`$n`
    dialect/tests.rs         124
    driver.rs                524   DbPool, PinnedConnection, Driver trait, open_pool, session setup
    error.rs                 101   sqlx::Error → DatabaseError classifier
    error/tests.rs            79
    exec.rs                  771   Stmt, Affected, Db, DDL locks, table cache, schema helpers,
                                   slow-query log, pinned-session helpers, duplicate sniffing,
                                   column_names, sha256_hex
    exec/tx.rs               221   Tx handle
    exec/tests.rs            479
    migration.rs             531   Migration, MigrationRunner, advisory lock, bookkeeping DDL
    migration/tests.rs       177
    pool.rs                  140   create_pool, database_url, open_unmanaged, memory_db, validate
    pool/tests.rs            222
    row.rs                   439   DbRow, Row decoding
    row/tests.rs              99
    sql.rs                   315   Ident, Upsert, UpsertBuilder, UpsertSet
    sql/ddl.rs               455   create_table, ensure_index, JSON index helpers, add_column
    sql/tests.rs             516
    test_support.rs           31   in-crate row builder (cfg(test))
  tests/
    mysql_live.rs            157
    postgres_live.rs         157
    sqlite_concurrency.rs    123
```

Concerns per fragment:

- `dialect.rs` — backend enum, six capability flags, 2 quoting entry points, SSL-mode
  spelling, placeholder rewriting with a hand-written SQL lexer (quotes, comments,
  dollar-quoted bodies). The lexer is the only non-trivial logic in the file.
- `driver.rs` — the concrete union (`DbPool`), `PinnedConnection`, the `Driver`
  trait (bind/rows_affected/scalar/wrap_row), execute/fetch helpers, `open_pool`
  with the SQLite pragmas and the per-backend session setup, pool options.
- `error.rs` — error → `DatabaseError` classification and four predicates.
- `exec.rs` — several concerns (see F2): statement type, affect count, `Db` + identity,
  two process-global caches, execution, schema helpers, plus free helpers.
- `migration.rs` — migration model, checksum, bookkeeping DDL, runner with a pinned
  session and advisory locks (`pg_advisory_lock` / `GET_LOCK`).
- `pool.rs` — the public construction entry points (`create_pool`, `open_unmanaged`,
  `memory_db`), URL rendering, validation.
- `row.rs` — concrete union and the tolerant decoders (string/int/float/bool/date/
  datetime/decimal/json).
- `sql.rs` + `sql/ddl.rs` — validated identifiers, portable upsert, portable DDL.
- `test_support.rs` — one function, `row_of`, that builds a row from SQL expressions.

Layout: no `Name/mod.rs` exists anywhere in the crate. Seven parents are
`Name.rs` **plus** a `Name/` directory (`exec`, `sql`, `dialect`, `error`,
`migration`, `pool`, `row`) — F9.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Fix |
|---|---|---|---|---|---|
| F1 | **P0** | duplication / layering | `FerrisCore/ferris-db/src/dialect.rs:1` | Dialect spelling is not single-owner: 5 crates match on `Dialect` and emit backend SQL | move the missing capabilities into `Dialect`/`sql` and delete per-crate matches |
| F2 | **P1** | fragmentation | `FerrisCore/ferris-db/src/exec.rs:765` | 771-line file with six unrelated concerns (>600 per `FerrisCore/AGENTS.md:150`) | split into `exec/{mod,stmt,db,schema,cache,helpers,tx,tests}.rs` |
| F3 | **P1** | layering / contract-drift | `FerrisCore/ferris-db/src/exec.rs:9` | public API names `sqlx` at 4 entry points while the doc promises it does not | make `DbPool`/`DbRow` crate-private; seal `fetch_scalar`; drop the sqlx-shaped predicates |
| F4 | **P1** | coupling | `FerrisCore/ferris-document/src/engine/support/sink.rs:172` | `Tx` has no catalogue API, so callers copy `Db::table_exists` SQL verbatim | add `Tx::table_exists` (and schema helpers) delegating to one implementation |
| F5 | **P1** | dead-code / contract-drift | `FerrisCore/ferris-db/src/exec.rs:573` | JSON-blob index subsystem targets a `data` column the storage contract forbids; only a `cfg(test)` builder calls it | delete `ensure_json_index`/`json_field_*` and the test-only builder |
| F6 | P2 | contract-drift | `FerrisCore/ferris-db/src/exec.rs:212` | `Db::new`, `with_dialect`, `pool`, `into_pool` public and unused; they bypass the single-construction rule | `pub(crate)`; keep `create_pool`/`open_unmanaged`/`memory_db` |
| F7 | P2 | contract-drift | `FerrisCore/ferris-db/src/exec.rs:246` | `Db::connect`'s doc claims it installs bookkeeping; only `create_pool` does | one public constructor, or correct the doc |
| F8 | P2 | dead-code | `FerrisCore/ferris-db/src/lib.rs:48` | 7 public items with no consumer (`map_error`, `column_names`, `from_url`, `try_quote_ident`, `supports_full_join`, `supports_snapshot_isolation`, `json_field_target`) | delete or demote |
| F9 | P2 | fragmentation / contract-drift | `FerrisCore/ferris-db/src/exec.rs:17` | 7 modules use `Name.rs` + `Name/`; Core `AGENTS.md:154` mandates `foo/tests.rs`, the audit rule forbids it | `Name/mod.rs` per module; resolve the two contracts |
| F10 | P2 | coupling / duplication | `FerrisCore/ferris-db/src/exec.rs:765` | SHA-256 free function lives in `exec`; four other crates own their own copy | move to `ferris-core`; one implementation |
| F11 | P2 | docs-drift | `FerrisCore/ferris-db/src/row.rs:373` | docs describe a single `data` JSON blob; storage is columnar (`AGENTS.md:173`) | rewrite the comments |
| F12 | P2 | coupling / correctness | `FerrisCore/ferris-db/src/exec.rs:147` | DDL lock and table cache claim per-database scope but key on per-handle `id` | key on a database identity (URL hash) or scope the claim to the handle |
| F13 | P2 | error-handling / docs-drift | `FerrisCore/ferris-db/src/lib.rs:12` | "`error::map` is the only path" — three more sites construct `DatabaseError` directly | document the specialisations or route them through `error` |
| F14 | P3 | resource | `FerrisCore/ferris-db/src/exec.rs:156` | `DDL_LOCKS`/`TABLE_EXISTS` entries are never removed on `close` | evict on `Db::close` or use weak handles |
| F15 | P3 | docs-drift | `FerrisCore/ferris-db/src/exec.rs:493` | broken sentence: `` (`DocumentEngine::delete`, ) `` | fix the comment |
| F16 | P3 | naming | `FerrisFramework/ferris-files/src/store/schema.rs:5` | `Row as DbRow` collides with the crate's real `DbRow` type | import as `Row` |
| F17 | P3 | error-handling | `FerrisCore/ferris-db/src/exec.rs:721` | duplicate index/column detected by message sniffing while `error.rs` uses driver predicates | one classification strategy |

### P0 / P1 evidence

- **F1 [P0] `Dialect` is not the single authority on dialect spelling.**
  `FerrisCore/ferris-db/src/dialect.rs:1`
  Quote: `//! The single authority on how SQL is spelled per backend.`
  In practice five crates branch on the enum and write backend SQL themselves:
  `FerrisCore/ferris-schema/src/search.rs:42`
  Quote: `"CREATE VIRTUAL TABLE IF NOT EXISTS {TABLE} \`
  (and `:55` / `:64` for GIN and MySQL `FULLTEXT`), `FerrisFramework/ferris-jobs/src/store/jobs.rs:45`
  Quote: `const fn claim_lock_clause(dialect: Dialect) -> &'static str {`,
  `FerrisCore/ferris-auth/src/user_store/login_support.rs:261`
  Quote: `pub(crate) const fn datetime_placeholder(dialect: Dialect) -> &'static str {`
  (duplicated verbatim at `FerrisCore/ferris-auth/src/invitation.rs:457`),
  `FerrisCore/ferris-document/src/list_sql/render.rs:207`
  Quote: `if dialect.supports_ilike() {`, and
  `FerrisFramework/ferris-server/src/observability/mirrors.rs:183`
  Quote: `match pool.dialect() {`.
  Why: the crate's headline rule is contradicted by its consumers; adding a fourth
  backend, or changing one backend's spelling, requires editing `ferris-db`,
  `ferris-schema`, `ferris-document`, `ferris-jobs`, `ferris-auth` and
  `ferris-server` — the exact "3+ crates" case in the severity table.
  Fix: the flags `supports_ilike`/`supports_create_index_if_not_exists` are the
  right shape; add `skip_locked()`, `datetime_cast()`, `fulltext_index_ddl()`,
  `fulltext_search()`, `like_predicate()` to `Dialect` (or to `sql`), and delete
  every `match dialect` outside this crate.

- **F2 [P1] `exec.rs` is a 771-line god file.**
  `FerrisCore/ferris-db/src/exec.rs:765`
  Quote: `pub fn sha256_hex(input: &str) -> String {`
  The file also owns an unrelated public row helper,
  `FerrisCore/ferris-db/src/exec.rs:753`
  Quote: `pub fn column_names(row: &DbRow) -> Vec<&str> {`,
  the DDL mutex registry at `:156`, the 30-second catalogue cache at `:175`, the
  five execution methods (`:322-448`), six schema helpers (`:480-613`), and the
  pinned-session helpers (`:689-718`). `FerrisCore/AGENTS.md:150` requires a
  hand-written file above 600 lines to be split in the same change.
  Why: one file carries statement, connection, cache, schema and hashing
  concerns; the crate cannot be read as one reason per module, and a change to
  the table cache, the DDL lock or the slow-query log all edit the same file.
  Fix: `exec/mod.rs` declaring `stmt.rs`, `db.rs` (constructors, id, slow query,
  execute/fetch), `schema.rs` (the `ensure_*`/`table_exists`/`drop_table` family),
  `cache.rs` (the two statics), `helpers.rs` (`is_slow`, `doctype_of`,
  `count_stmt`), `tx.rs`; move `sha256_hex` out of the module entirely (F10).

- **F3 [P1] The public API leaks `sqlx` types, contrary to its own promise.**
  `FerrisCore/ferris-db/src/exec.rs:9`
  Quote: ``//! The convenience methods here return framework types only — no `sqlx` type``
  and `FerrisCore/ferris-db/src/exec.rs:14`
  Quote: ``//! the concrete row [`Row::new`] accepts. Those three signatures name``
  (“and that is the whole set”). The set is larger:
  `FerrisCore/ferris-db/src/lib.rs:47` Quote: `pub use driver::DbPool;`
  re-exports `FerrisCore/ferris-db/src/driver.rs:35` Quote: `pub enum DbPool {`
  whose variants are `sqlx::SqlitePool`/`PgPool`/`MySqlPool` (`:36-38`);
  `FerrisCore/ferris-db/src/lib.rs:57` Quote: `pub use row::{DbRow, Row};`
  re-exports `FerrisCore/ferris-db/src/row.rs:28` Quote: `pub enum DbRow {`
  with `SqliteRow`/`PgRow`/`MySqlRow` payloads, plus
  `FerrisCore/ferris-db/src/row.rs:151` Quote: `pub fn new(inner: DbRow) -> Self {`;
  `FerrisCore/ferris-db/src/error.rs:30`
  Quote: `pub fn classify(error: &sqlx::Error) -> DatabaseError {`;
  `FerrisCore/ferris-db/src/row.rs:434`
  Quote: `pub fn optional<T>(result: std::result::Result<Option<T>, sqlx::Error>) -> Result<Option<T>> {`;
  and the generic bounds of the only scalar reader,
  `FerrisCore/ferris-db/src/exec.rs:427`
  Quote: `for<'r> T: Decode<'r, Sqlite>`.
  Why: the crate's contract is that “the other crates stop depending on `sqlx`”;
  these signatures make a sqlx-version upgrade a public-API break and invite a
  caller to execute outside `Db` (bypassing dialect rendering, slow-query logging
  and the DDL lock). Nothing outside the crate uses them today (see §5), so the
  cost of closing the surface is zero.
  Fix: `DbPool`/`DbRow`/`PinnedConnection`/`Driver` become `pub(crate)`; drop the
  re-exports and `Db::pool`/`into_pool`/`Row::new`; replace `fetch_scalar<T>`
  with a sealed set of supported scalars (`i64`, `u64`, `f64`, `bool`, `String`)
  or return `Value`; delete `error::is_*`/`row::optional` (callers never hold a
  `sqlx::Error`) and, if a retry predicate is needed, expose it on
  `ferris_core::Error`/`DatabaseError`.

- **F4 [P1] `Tx` lacks the catalogue API, so callers duplicate dialect SQL.**
  `FerrisCore/ferris-document/src/engine/support/sink.rs:172`
  Quote: `let sql = match self.dialect() {`
  The three queries that follow (`:173-181`) are byte-identical to
  `FerrisCore/ferris-db/src/exec.rs:502`
  Quote: `let sql = match self.dialect {`
  (`sqlite_master` / `information_schema.tables` / `pg_catalog.pg_tables`).
  `Tx` exposes `execute`, `execute_script`, `fetch_*`, `count`, `upsert`,
  `commit`, `rollback` (`exec/tx.rs:123-216`) but no `table_exists`, so a
  transaction cannot ask the question its sibling can.
  Why: the “single owner of dialect” claim fails inside the engine, and the two
  copies can drift (a backend's catalogue query changed in one place only).
  Fix: `Tx::table_exists` (and the `ensure_*` family) delegating to a shared
  private `catalogue_query(dialect)`; with F1's capability work, the query itself
  moves into `Dialect`.

- **F5 [P1] The JSON-blob index subsystem serves a column that does not exist.**
  `FerrisCore/ferris-db/src/exec.rs:573`
  Quote: `pub async fn ensure_json_index(`
  and its builders `FerrisCore/ferris-db/src/sql/ddl.rs:331`
  Quote: `pub fn json_field_target(dialect: Dialect, field: &str) -> Result<String> {`,
  `:311`, `:374`, all target a `data` JSON column on a document table. The only
  caller of the SQL builders is a test-only function,
  `FerrisCore/ferris-schema/src/migration/runner.rs:170`
  Quote: `#[cfg(test)]`
  (`create_table_statements`, which also acknowledges the removal at
  `FerrisCore/ferris-schema/src/registry/tests.rs:191`:
  Quote: ``// `create_doc_type_statements`; there is no JSON expression target left.``
  and `Db::ensure_json_index` has no caller at all (grep in §5).
  Why: the framework storage is columnar and `AGENTS.md:173` states
  “A `tab<DocType>` table has **no JSON `data` column**”; a public subsystem that
  emits DDL against it is legacy the greenfield rule says to delete, and it keeps
  `sql/ddl.rs` and `exec.rs` carrying code no production path can execute.
  Fix: delete `Db::ensure_json_index`, `sql::{ensure_json_index, json_field_target,
  json_field_column}`, their tests, and the `#[cfg(test)] create_table_statements`
  which is the last producer.

### P2 notes worth quoting

- **F7** — `FerrisCore/ferris-db/src/exec.rs:246`
  Quote: `/// This is the single entry point for creating a connection; it applies the`
  (“…creates the SQLite file if missing and installs the migration bookkeeping
  table”), but `connect` only validates and opens (`:249-252`);
  `FerrisCore/ferris-db/src/pool.rs:28`
  Quote: `crate::migration::ensure_bookkeeping(&db).await?;`
  which is `create_pool` (`pool.rs:26`) and not `Db::connect`.
  A caller of `Db::connect` (three live tests do) gets no bookkeeping until a
  migration runner creates it lazily.
- **F12** — `FerrisCore/ferris-db/src/exec.rs:147`
  Quote: `/// Serializes schema writes (DDL) per database.`
  but the key is `Db::id`, and the same doc admits at `:240` that “two separately
  opened pools — even against the same file — get different values”. Two handles
  on one SQLite file therefore take different mutexes and different catalogue
  caches, which is the failure mode the lock was added to prevent.

## 5. Duplication and overlapping ownership

| Concept | Owners | Verdict |
|---|---|---|
| Dialect spelling | `ferris-db/src/dialect.rs:1` **and** `ferris-schema/src/search.rs:40`, `ferris-jobs/src/store/jobs.rs:45`, `ferris-auth/src/user_store/login_support.rs:261`, `ferris-auth/src/invitation.rs:457`, `ferris-document/src/list_sql/render.rs:207`, `ferris-server/src/observability/mirrors.rs:183` | **Duplicated** (F1) |
| Table-exists SQL | `ferris-db/src/exec.rs:502-511` **and** `ferris-document/src/engine/support/sink.rs:172-181` | **Duplicated** (F4) |
| JSON field indexing | `ferris-db/src/sql/ddl.rs:311-422` **and** `ferris-schema/src/migration/runner.rs:199-243` (test-only) | **Dead** (F5) |
| Connection URL | `ferris-db/src/pool.rs:36` (adds SSL + `mode=rwc`) **and** `ferris-core/src/config/models/database.rs:92` (base) **and** `ferris-core/src/tenant.rs:74` (`TenantConfig::database_url`, no SSL/mode) | `ferris-core` builds, `ferris-db` decorates — acceptable, but the tenant helper returns a URL with different semantics (P3, noted here) |
| SHA-256 hex | `ferris-db/src/exec.rs:765`, `ferris-auth/src/crypto.rs:21`, `ferris-files/src/store/schema.rs:105`, `ferris-server/src/tls.rs:71`, `ferris-wasm/src/trust.rs:735` | **Five owners** of one primitive (F10) |
| Error classification | `ferris-db/src/error.rs:30` (driver predicates) **and** `ferris-db/src/exec.rs:721,735` (message sniffing) | Same crate, two strategies (F17) |
| Migration bookkeeping vs DDL generation | `ferris-db/src/migration.rs` (runner, checksums, advisory lock) **and** `ferris-schema/src/migration/runner.rs` (DocType DDL, hashed versions) | **Not** duplication: the schema runner *owns* an `ferris_db::MigrationRunner` field (`:14`) and delegates `migrate`/`pending` to it. Keep. |
| SQL execution | `Db`/`Tx` only | **Single owner.** No `sqlx::` item is used outside this crate (grep command and result below) |
| Connections | `create_pool`/`Db::connect`/`open_unmanaged`/`memory_db` | One crate, four public doors (F6/F7) |
| `Db` identity | `Db::id` | **Single owner**, 21 consumer sites |

Negative greps used (run from `/home/stvll/environments/rust/ferris`):

```
$ grep -rn 'Db::new\|with_dialect\|into_pool\|ferris_db::DbPool' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'
FerrisCore/ferris-schema/src/migration/runner.rs:23:    /// `with_dialect` that defaulted to `Dialect::Postgres`.
(only a doc comment; no call site)
# `.pool()` call sites elsewhere resolve to `PluginStore::pool() -> &Db`
# (`FerrisFramework/ferris-wasm/src/store/registry.rs:329`), not `Db::pool`.

$ grep -rn 'map_error' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'
(empty)

$ grep -rn 'Dialect::from_url\|try_quote_ident\|supports_full_join\|supports_snapshot_isolation' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'
(empty)

$ grep -rn 'ensure_json_index' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'
FerrisCore/ferris-schema/src/migration/runner.rs:204:                statements.extend(ferris_db::sql::ensure_json_index(
FerrisCore/ferris-schema/src/migration/runner.rs:236:                statements.extend(ferris_db::sql::ensure_json_index(
(both inside the #[cfg(test)] function at :170-171; `Db::ensure_json_index` has no caller anywhere)

$ grep -rn 'Row::new(' --include='*.rs' FerrisCore FerrisFramework | grep -v '/ferris-db/'
(empty)
```

What is already correct and must not be disturbed: the concrete-driver union
(no `sqlx::Any`), `Stmt::for_dialect` placeholder rendering, `Ident` validation,
`create_table`/`ensure_index` idempotence, the pinned-session migration batch,
the 30-second `table_exists` cache with invalidation on every DDL helper, and the
`sqlx`-free manifests of every other crate.

## 6. Proposed target structure

```
FerrisCore/ferris-db/src/
  lib.rs                    module declarations + narrow re-exports
  dialect/mod.rs            Dialect enum + capability surface (no logic)
    postgres.rs             capabilities + fragments + ssl spelling
    mysql.rs
    sqlite.rs
    tests.rs
  driver.rs                 crate-private: DbPool, PinnedConnection, Driver, open_pool
  error.rs                  classify/map only (no sqlx in the public signature)
  exec/mod.rs               Db handle: identity, slow query, begin
    stmt.rs                 Stmt, Affected
    db.rs                   execute/fetch/count/health/close
    schema.rs               ensure_table/table_exists/drop_table/ensure_index/ensure_column
    cache.rs                DDL_LOCKS + TABLE_EXISTS
    helpers.rs              is_slow, doctype_of, count_stmt
    tx.rs                   Tx, including the schema/catalogue delegates (F4)
    tests.rs
  migration/mod.rs          Migration model + runner
    bookkeeping.rs          table DDL + checksum
    lock.rs                 Postgres/MySQL advisory lock
    tests.rs
  pool/mod.rs               create_pool, open_unmanaged, memory_db, validate
    url.rs                  database_url (decorates ferris-core's connection_url)
    tests.rs
  row/mod.rs                Row + DbRow (DbRow crate-private)
    decode.rs               try_get/typed getters
    tests.rs
  sql/mod.rs                Ident, Upsert*
    ddl.rs                  create_table, ensure_index, add_column
    tests.rs
  test_support.rs
```

Ordered changes:

1. **Close the surface (F3, F6, F8).** `DbPool`, `DbRow`, `PinnedConnection`.
   `Driver` → `pub(crate)`; remove `pub use driver::DbPool`, `pub use row::DbRow`,
   `Db::pool/into_pool/new/with_dialect`, `Row::new`, `map_error`,
   `column_names`, `Dialect::{from_url, try_quote_ident, supports_full_join,
   supports_snapshot_isolation}`, `row::optional`. Keep `create_pool`,
   `open_unmanaged`, `memory_db` as the construction doors, and make `Db::connect`
   private (or make it call `ensure_bookkeeping`; F7).
2. **Seal `fetch_scalar` (F3).** Replace the three-driver bound with a closed
   `Scalar` trait implemented for `i64/u64/f64/bool/String` inside the crate, or
   return `ferris_core::Value`. Five external call sites, all `i64`/`String`.
3. **One dialect authority (F1/F4).** Add the missing capabilities to `Dialect`
   (`skip_locked`, `datetime_cast`, `fulltext_*`, `like_predicate`,
   `catalogue_table_exists`) with one fragment file per backend; rewrite
   `ferris-schema/search.rs`, `ferris-jobs/store/jobs.rs`, the two `ferris-auth`
   `datetime_placeholder`s, `ferris-document/list_sql/render.rs` and
   `ferris-server/observability/mirrors.rs` to call them. This is the Core-first
   change; it does not touch the WIT.
4. **Split `exec.rs` (F2)** as above; move `sha256_hex` to `ferris-core` and
   update the single caller `ferris-document/src/runtime.rs:347`.
5. **Delete the JSON-blob subsystem (F5)** and the `#[cfg(test)]`
   `create_table_statements` that is its only producer.
6. **Layout (F9).** Convert the seven parents to `Name/mod.rs`; keep tests in
   `Name/tests.rs`. Resolve the conflict between `FerrisCore/AGENTS.md:154`
   (which mandates `foo/tests.rs`) and the audit layout rule by making the rule
   say “`Name/mod.rs` + `Name/tests.rs` is the sanctioned test fragment”.

## 7. Risks and open questions

- **No build was run** (audit rules). The visibility changes in §6 are based on
  grep, which shows no external use of the removed items; a compile of the 17
  dependants is still the gate that proves it.
- **F1 is a cross-crate refactor** (6 crates). It should land as one Core change
  with all callers updated; the Framework crates (`ferris-jobs`, `ferris-server`)
  follow in the same wave, otherwise the tree keeps both spellings.
- **`Db::connect` vs `create_pool`**: three live tests call `Db::connect` directly
  (`ferris-document/tests/typed_live.rs:120`, `search_live.rs:131`,
  `ferris-auth/tests/session_store_live.rs:81`); removing or privatising it means
  moving them to `open_unmanaged`/`create_pool`.
- **`Db::id` scope (F12)** needs a product decision: hash the connection URL
  (stable per database, but leaks credentials into a key), or accept per-handle
  identity and document that only one handle may exist per database.
- **Hash ownership (F10)**: moving `sha256_hex` to `ferris-core` adds `sha2` there;
  the alternative is a small `ferris-hash` module. Either way four other crates
  should delete their copies, which is outside this front.
- **Live MySQL/Postgres tests** were not executed; the session-setup and
  `GET_LOCK` paths are reviewed, not proven.
- Not verified: whether any deployment relies on `Db::pool()`/`into_pool()`
  out-of-tree; whether the `_ferris_search` FTS5/FULLTEXT tables are still created
  at runtime (the DDL is built in `ferris-schema`, run by `ferris-document`).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/dialect.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/driver.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/exec.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/migration.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/pool.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/row.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/sql.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/test_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/dialect/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/error/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/exec/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/exec/tx.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/migration/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/pool/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/row/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/sql/ddl.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/src/sql/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/tests/mysql_live.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/tests/postgres_live.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-db/tests/sqlite_concurrency.rs
