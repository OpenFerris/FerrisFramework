# Auditoría del sistema de base de datos

Fecha: 2026-12-05. Alcance: `ferris-db`, el motor de documentos
(`ferris-document`), la capa `ferris-api`, el arranque del servidor, la cola de
jobs y el store de sesiones. Versión del contrato: **0.4.0**.

## Veredicto

El *boundary* estaba bien diseñado, pero el sistema no estaba al máximo y tenía
dos fallos de concurrencia reales: el contador de naming no era atómico y varias
operaciones abrían una segunda conexión dentro de una transacción. Además, el
fallback de listas podía materializar una tabla entera y el camino de escritura
duplicaba trabajo (auditoría, integraciones, tags, historial). Esta pasada cierra
esos puntos y deja una línea base reproducible.

## Cambios

### Concurrencia y corrección

- **Naming atómico en una sentencia.** `NamingSeriesStore::bump_row` hace todo el
  read-modify-write en SQL: `INSERT … ON CONFLICT DO UPDATE … RETURNING current`
  en SQLite/PostgreSQL y `INSERT … ON DUPLICATE KEY UPDATE current =
  LAST_INSERT_ID(current + 1)` en MySQL (la lectura de `LAST_INSERT_ID()` cae en
  la misma conexión porque el sink es una transacción). El contador de
  `Document Naming Rule` usa el mismo patrón. Regresión: 32 creates concurrentes
  con `max_connections = 4`, todos únicos; el benchmark de 32 tareas termina sin
  deadlocks en MariaDB.
- **Una sola conexión por transacción.** `authorize_via`/`share_allows_via`
  leen `tab_share` por el `WriteSink` de la transacción; `apply` resuelve el
  `DocShape` antes de abrirla; `update` reautoriza por el mismo sink. El
  `ensure_runtime_tables` tiene un fast-path sin mutex.
- **SQLite con concurrencia real.** Se elimina el cap de una conexión. WAL,
  `busy_timeout` y `BEGIN IMMEDIATE` se mantienen; el pool usa
  `max_connections` (8 por defecto en sitios generados). El `acquire_timeout`
  es independiente del connect timeout (30 s por defecto,
  `FERRIS_DB_ACQUIRE_TIMEOUT_SECS`).
- **Listas acotadas.** El fallback que filtra en Rust usa `LIMIT cap + 1`
  (`MAX_LIST_SCAN = 50_000`) y devuelve un error tipado antes de leer hijos. El
  caso `Owner + shares` se empuja a SQL con `(owner = ? OR name IN (…))`.
- **Amend** reintenta el nombre si dos amends concurrentes chocan.

### Rendimiento

- **Menos DDL y catálogo por escritura.** `tab_series` se crea una vez por base;
  `table_exists` tiene caché de 30 s invalidada por las ayudas DDL; el lock DDL
  es por base, no global.
- **Metadata cacheada.** `dyn_meta` cachea acciones/links/tipos de permiso por
  `(Db::id, doctype, generación)`; las consultas filtran por `document_type` en
  SQL en vez de leer la tabla completa. Las escrituras a `DocType Action`,
  `DocType Link` y `Permission Type` invalidan la caché.
- **Historial exento para logs.** `Audit Event`, `Path Log`, `API Request Log`,
  `View Log`, `Error Log`, `Activity Log` y `Access Log` no escriben
  `tab_version`; los DocTypes de negocio sí.
- **Escritura menos amplificada.** `Audit Event` sale de los hooks de
  integración; las integraciones cachean 30 s la respuesta “no hay
  webhook/automation/assignment/milestone”, y una escritura a uno de esos
  DocTypes de configuración invalida la caché al instante (el TTL solo cubre
  cambios hechos fuera de proceso); el tag sync no toca la base si el documento
  no trae tags.
- **Lecturas por lote.** Engagement resuelve permisos en lotes de 8; versiones
  pagina (100 por defecto, 500 máximo) y restaura una sola; workspace consulta
  por nombre; `mark-all-read` es un único `UPDATE`; la importación `insert` usa
  `create_bulk` con fallback por fila para reportar errores.
- **Sesiones de servidor.** PostgreSQL recibe `statement_timeout`,
  `idle_in_transaction_session_timeout` y `search_path`; MySQL/MariaDB recibe
  `max_execution_time`/`max_statement_time` y `READ COMMITTED`. MariaDB 11.8
  activa `innodb_snapshot_isolation` por defecto y, bajo `REPEATABLE READ`, un
  `UPDATE` sobre una fila leída antes falla con el error 1020; las transacciones
  del motor son unidades CRUD cortas, así que `READ COMMITTED` evita el aborto y
  deja que el escritor concurrente espere el row lock. `[server] workers` ya se
  aplica al runtime; el doctor reporta el pool efectivo.
- **Jobs.** El claim usa `FOR UPDATE SKIP LOCKED` en PostgreSQL/MySQL.
- **API keys.** La autenticación por token resuelve la clave con un `SELECT`
  indexado y luego lee el documento por el motor, en vez de una lista + count.
- **Storage snapshot** cacheado 60 s.

## Verificación

- `ferris-db`: tests de pool, SQL, ejecución, concurrencia SQLite y live
  PG/MySQL.
- `ferris-schema`: caché de metadata y filtros SQL.
- `ferris-document`: naming concurrente, batch, transiciones, historial de
  logs, listas acotadas.
- `ferris-api`: engagement, versiones, notificaciones, import, tags,
  workspace.
- `ferris-jobs`/`ferris-server`/`ferris-cli`: claim, integraciones, storage,
  doctor, workers.
- Benchmark `ferris-document/tests/bench_db.rs` (ignorado por defecto):
  create/list/get/update con 1/8/32 tareas.

## Resultados del benchmark

`ferris-document/tests/bench_db.rs`, `--release`, 1/8/32 tareas; p50 por
operación (ms), 0 errores en los tres motores.

| Motor | create | list | get | update |
|---|---|---|---|---|
| SQLite (8 conexiones) | 0,90 / 1,15 / 19,9 | 0,80 / 3,62 / 14,6 | 0,24 / 0,25 / 0,92 | 0,98 / 1,22 / 17,8 |
| PostgreSQL 17 (32) | 10,9 / 16,1 / 62,1 | 2,33 / 3,24 / 8,14 | 1,32 / 1,36 / 3,57 | 8,67 / 7,77 / 15,4 |
| MariaDB 11.8 (32) | 11,2 / 58,2 / 42,6 | 2,83 / 3,18 / 10,2 | 0,83 / 1,15 / 4,31 | 8,32 / 11,5 / 24,2 |

Línea base SQLite previa a la pasada: create 2,74 / 18,0 / 82,5; list 1,45 /
10,2 / 34,8; get 0,25 / 2,4 / 8,9; update 1,2 / 9,2 / 45,5, con 2 errores de
naming en el caso concurrente.

## Límites declarados

- El historial sigue siendo obligatorio para DocTypes de negocio; no hay flag
  por DocType en esta pasada. Los logs del framework están exentos.
- El fallback de listas con `User Permission` sigue siendo acotado, no
  empujado a SQL; una tabla > 50 000 filas con permisos por fila devuelve un
  error tipado en vez de materializarse.
- `update` conserva la pre-lectura de autorización; en PostgreSQL/MySQL podría
  reducirse a una lectura, pero la pre-lectura mantiene el orden 400-before-403
  y el camino SQLite.
- El historial de versiones del motor (`VersionManager::get_versions`) sigue
  devolviendo todas las filas; la ruta HTTP ya pagina.
- No se añadió caché de sesiones en memoria: la invalidación multi-proceso no
  es segura con el store actual.
