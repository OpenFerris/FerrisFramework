# Primitivas ERP para Ferris — verificación y plan

**Fecha:** 2026-12-01
**Repos:** FerrisFramework `815127de` (`develop`) · FerrisCore `28928ce` (`develop`) · FerrisDocs `fcb5f9b7`
**Método:** lectura de código (`archivo:línea`), sin compilar ni ejecutar tests.
**Alcance:** contrastar las 15 primitivas propuestas con el contrato 0.4.0 real y
ordenar el trabajo. Las cifras de ERPNext (537 DocTypes, 1.729 reglas, etc.) son
externas y **no** se han verificado aquí.

---

## 1. Veredicto por primitiva

| # | Primitiva | Veredicto | Brecha real |
|---|---|---|---|
| P0.1 | Identidad de servicio | **Parcial** | `handle_job` pasa `None`; `JobContext.user_id` existe y **nunca se rellena**; lifecycle anónimo; no hay roles de app ni auditoría. `None` no es Guest en el motor: es anónimo con default-deny. |
| P0.2 | `apply` + transición | **Parcial** | `ApplyKind` tiene 3 variantes, pero el WIT `op-kind` ya tiene 4 (`create`). `set_docstatus_in_tx` existe y es privado. Los `after-*` de `apply` corren **dentro** de la transacción (eventos fantasma). Naming sólo se quema en los caminos `create`. |
| P0.3 | Declaración masiva | **Parcial** | `describe()` tiene presupuesto propio (~10 s), pero **todas** las declaraciones comparten ese único presupuesto. El descriptor ya admite N DocTypes (subset). Validación previa, registro incremental. `declare-doctype` fuera de `describe` se acepta y se pierde. No hay detección de duplicados intra-lote. |
| P0.4 | Concurrencia real | **Hecho (pool por app)** | Cada app se sirve desde un `PluginPool`: `Vec<Arc<Plugin>>` con selección least-busy y desempate round-robin. `[wasm] instances_per_app` (default `1`) + override por app; `describe()` una vez por app; trap por instancia. `threads` sigue reservado (no hay target Rust que emita un componente threaded válido). Ver Fase 7. |
| P0.5 | Entrega duradera | **Confirmado** | Cola en memoria `MAX_PENDING = 1024` **por store** (no por app), descarta el evento nuevo con `warn!`; reintento sólo ante trap (2); sin outbox, DLQ ni backpressure. |
| P1.6 | Reglas | **Parcial** | Soporta `== != > < ... && \|\| !`, `in`, listas. No soporta `===`, `!==`, `__islocal`, `__unsaved`, `parent.`, `.length`, `.includes`. **Lo grave:** varios de esos se resuelven como campo vacío y desactivan la regla en silencio; sólo `===`, `!==` y `.includes(...)` fallan. `depends_on` no se evalúa en servidor por diseño. |
| P1.7 | Defaults / `fetch_from` | **Parcial** | `Today/Now/__user/:Company` no existen (0 ocurrencias). Defaults de servidor sólo para `Single`; en el resto se guardan literales o no se aplican. `fetch_from` sólo en el Desk. No hay `DefaultProvider`. |
| P1.8 | `select` / Links / `link_filters` | **Parcial** | No hay `Permission::Select`; el flag `select` de `Custom DocPerm` es un override de reglas, no el derecho. `validate_link` es un **no-op** que dice lo contrario en su comentario; un Link inexistente se guarda. `link_filters` no existe. |
| P1.9 | Decimal/moneda | **Hecho (núcleo)** | `Value::Decimal` (`rust_decimal`), bind/lectura exactos, agregados en `Decimal`, planner con pushdown numérico en Postgres/MySQL y residuo exacto en SQLite, Desk y bindings sin `f64`. Queda fuera de esta fase el redondeo configurable por campo (la escala declarada hoy se valida, no se negocia). |
| P1.10 | Client Script campo/grid | **Hecho** | API con `doc`, `get_value`, `set_value`, `refresh`, `refresh_field`, `set_field_property`, `call`, `on/off` y `on_field_change`/`on_row_add`/`on_row_remove`/`on_row_change`. El reducer puro emite `FormEvent` (`FieldChanged`, `RowAdded`, `RowRemoved`, `RowChanged`) sólo ante un cambio real; el envelope wasm los publica y el Desk los entrega tras aplicar la vista, con guarda de reentrada (un handler en ejecución no se repite en la misma pasada) y sin `eval`. `refresh_field` re-proyecta un campo sin leer el documento; `set_field_property` sólo cambia `label`/`read_only`/`hidden` en la vista (lista blanca) y el servidor revalida al guardar. |
| P1.11 | Reportes grandes | **Parcial** | `Report` no declara filtros; Query Report los pinta desde placeholders, Script Report recibe `{}`. `PreparedReport` es andamiaje: tabla + `prepare` síncrono llamado sólo por un test, sin job ni ruta de creación. Topes 10k/50k y 30 s. |
| P1.12 | Presupuestos | **Hecho (por export)** | Presupuesto propio para HTTP (10 s), job (60 s, acotado por `Job.timeout`), `describe` (30 s) y lifecycle (60 s), con techos de operador en `[wasm]` que fallan el boot si se exceden. El timeout de epoch es el error tipado `timeout` (504), no un trap. Queda la cuota por app/rol y las métricas. |
| P1.13 | Import/export por cursor | **Parcial** | `MAX_IMPORT_ROWS = 1.000`, `MAX_EXPORT_ROWS = 10.000`, `OFFSET` confirmado. Sin keyset ni checkpoint persistido; el export pagina por offset. |
| P1.14 | Observabilidad por app | **Hecho** | `ferris-wasm/src/metrics.rs` cuenta por app y export: llamadas, errores, timeouts, traps, duración (total/máximo) y espera de lock; el snapshot añade tamaño de pool, in-flight, memoria viva/límite y el outbox durable (`PluginStore::metrics_snapshot`). `Path Log`/`API Request Log` guardan `app`, `export` y `request_id` (columnas declaradas; el motor añade las que falten con `ALTER TABLE` idempotente). `GET /api/console/metrics` sirve el snapshot a `System Manager`/`Administrator`. `handle-job` recibe el `job-id` en `platform.context` y cada línea de job lo incluye con app, tipo, duración y resultado. Queries lentas: `[database] slow_query_ms` (alias `[db]`, default 500) registra SQL parametrizado y `doctype`, sin valores. |
| P1.15 | DocTypes de framework | **Hecho** | El DocType de release es `App Version`; `tab_version` queda como historial. `Role Profile`/`Module Profile` y `User.role_profile` se retiraron (duplicaban `User.roles`/`allow_modules`). `Has Role` es la child table de `Workspace.roles` y `visible_to` la consulta: no concede roles. `Notification Log` se retiró (nadie lo escribía). La lista de reservados cubre todos los DocTypes de framework, incluidas las verticales. `User` gana `first_name`/`last_name`/`phone`/`company`; `Report` gana `module`/`is_standard`/`disabled` y el runner respeta `disabled`; `Print Format` declara `disabled`. |

---

## 2. Correcciones al análisis

1. **`None` no es Guest en el motor.** Es Guest en `platform.current-user`/`can`
   (`host_impl/context.rs:121-138`) y anónimo con default-deny en `data.*`
   (`ferris-document/src/engine/support/perm.rs:439-450`). Hoy `can` puede decir
   «sí» y `get` devolver `permission-denied` en la misma llamada.
2. **`JobContext.user_id` no se ignora: nunca se rellena.** Sólo se usa
   `with_attempt` en el worker; ningún llamador invoca `with_user`
   (`ferris-jobs/src/job.rs:228-264`, `worker/processing.rs:93-94`).
3. **Los lifecycle hooks anónimos contradicen el WIT**, que promete «the site
   operator» y que son el lugar para sembrar datos
   (`ferris-wasm/wit/ferris.wit:1663-1682` vs `plugin/lifecycle.rs:95,120`).
   Hoy un `app-install` sólo puede escribir `config` y `/world`.
4. **`write-op` tiene cuatro variantes**, no tres: `create` además de
   `update/upsert/delete` (`ferris.wit:427-436`). `ApplyKind` es un tipo interno.
5. **`describe()` no comparte el presupuesto de la petición**: tiene el suyo
   (~10 s). Lo cierto es que todas las declaraciones comparten ese único
   presupuesto (`plugin/call.rs:98-109,170-189`).
6. **Los `after-*` no siempre van post-commit.** `apply` upsert/update,
   `create_bulk` y `set-status` los ejecutan antes o dentro de la transacción.
   Un lote revertido puede emitir eventos de filas que no existen.
7. **El naming no se quema en `apply`** (mint in-tx), pero sí en `create` y
   `create_bulk`, que mintean antes de abrir la transacción.
8. **`validate_link` no valida.** El comentario dice que lo hace el engine; no
   hay comprobación de existencia en `engine/write` ni en `validation`.
9. **`Currency` no es `DOUBLE` en el DDL**, pero sí era `f64` en bind, lectura
   y agregados: el problema era Rust, no el tipo SQL. Ya está corregido con
   `Value::Decimal`, bind/lectura exactos y agregados en `Decimal` (Fase 2).
10. **`declare-doctype` fuera de `describe()` no falla**: devuelve `Ok` y se
    pierde porque el drenaje ocurre una sola vez (`host/imports/schema.rs:41-52`).
11. **La cola de eventos es por store, no por app**; una app ruidosa consume el
    cupo de las demás (`store/registry.rs:37-41`, `store/events.rs:331-333`).
12. **`threads` no se puede activar por configuración**: sólo por
    `RuntimeConfig` programático; el CLI usa `Default`
    (`plugin_boot.rs:245-249`).
13. **`App Version` no es el `Version` de Frappe.** El historial real es
    `tab_version` (`ferris-document/src/versioning.rs:10-42`); el DocType de
    release se llama `App Version` (`ferris-server/src/doctypes.rs`). El nombre
    `Version` queda reservado para que un DocType no lo reclame.

---

## 3. Plan por fases

Cada fase es un PR independiente, con gates de §4 de `AGENTS.md`. El esfuerzo
es de orden de magnitud (ingeniero senior, sin QA ni migración).

### Fase 0 — Corrección de bugs de contrato (Core, ~1 semana)

No añade primitivas; elimina comportamientos que invalidarían cualquier cosa
construida encima.

- Mover los `after-*` de `apply`/`create_bulk`/`set_docstatus` a **post-commit**,
  recolectando documentos antes de encolar (`engine/write/apply.rs`,
  `insert.rs`, `docstatus.rs`). Test de regresión: lote revertido no emite
  eventos; `submitted` es visible para el propio handler.
- Rechazar `schema.declare-doctype` después del primer `describe()` con
  `validation-failed` (3 líneas, sin WIT).
- Detectar duplicados intra-lote en `prepared_metas`.
- Corregir el WIT donde miente: principal de lifecycle y alcance de
  `declare-doctype` (sin cambio de tipos).

**Aceptación:** ningún evento describe una fila revertida; un `declare-doctype`
tardío falla con error tipado; un lote con dos DocTypes iguales se rechaza.

### Fase 1 — P0.1 Identidad de servicio (1–2 semanas)

- Rellenar `JobContext.user_id` al encolar desde una petición autenticada y
  resolverlo en `PluginJobHandler::handle` → `handle_job_as`.
- Principal de servicio `app:<name>` para cron y lifecycle, con roles declarados
  en `plugin.toml` y **aprobados por el operador** en `grants.toml` (contrato
  nuevo, aditivo). La app no puede autoconcederse roles.
- `lifecycle_hook_for(..., principal)` y CLI pasando el operador del site.
- Auditoría: `jobs.created_by` (la tabla ya tiene `metadata`) y evento
  `AppInstalled`/`AppMigrated`.
- Alinear `platform.current-user`, `platform.can` y el motor: un mismo `None`
  no puede ser Guest en un plano y anónimo en otro.

**Aceptación:** un job escribe en sus DocTypes con permisos de servicio;
`current-user` devuelve `app:<name>` en cron y el usuario en jobs de petición;
un job no puede actuar como usuario arbitrario; el operador ve y aprueba roles;
queda traza app/job/principal.

**Implementado (2026-12-02).** `plugin.toml.service_roles` es la petición y
`grants.toml.service_roles` la aprobación; el boot resuelve
`User { id: "app:<name>", roles: aprobados }`. Los jobs sellan `created_by` con
el usuario ambiental o `app:<name>`, el worker lo entrega a `handle_job_as` y el
lifecycle corre como `site-operator` con auditoría `AppLifecycle`.
`platform.can` comparte identidad y autorización con `data.get` (incluido el
caso anónimo). El contrato completo está en
[`service-identity.md`](service-identity.md).

**Riesgo:** dar principal de sistema a lifecycle sin aprobación convierte
`app install` en ejecución arbitraria sobre DocTypes.

#### Implementado (2026-12-03): `hooks.json.scheduler` ya dispara

La tabla `scheduler` de `hooks.json` dejó de ser sólo validada. En cada pasada
de metadatos (`app install`, `site install-app`, `migrate` y el boot de
`serve`/`dev`):

- `ferris-server::app_schedules::plan` convierte cada entrada en un
  `Schedule` con id determinista `(app, handler, cadencia)`, cron de 5–6 campos
  o cadencia fija (`hourly|daily|weekly|monthly|yearly`; `all` se rechaza porque
  es el tick del propio scheduler) y cola vacía, que el `Scheduler` rellena con
  el `[jobs] default_queue` del despliegue al cargar la fila.
- `apply` hace upsert de esa fila en `schedules` (idempotente: reinstalar no
  duplica) y **poda** las que el archivo ya no declara. Sólo toca filas con id
  `app-hook-*` y los tags `hooks.json` + `plugin:<app>`: los horarios creados en
  runtime con `jobs.schedule` (id UUID, sin esos tags) quedan intactos. Al
  reaplicar, conserva contadores, `enabled` y `next_run`.
- El tick no ejecuta la app: encola un job `ferris.app-hooks.scheduler` con
  `created_by = app:<name>` (el scheduler ya lo deriva del tag `plugin:<app>`) y
  payload `{app, handler, cadence}`. `SchedulerHookJob` (worker) resuelve el
  principal de servicio con `PluginStore::resolve_job_user`, comprueba que el
  handler pertenece a esa app y llama al método publicado con
  `ferris_document::with_user`. Reintentos y dead-letter son los del sistema de
  jobs.
- `server_script:<name>` no es aceptable en `scheduler`: el validador de Core
  ya lo rechaza con `InvalidHandler` (un script sólo corre en un evento de
  documento o como método `script.<name>` de una fila `API`). El host repite el
  rechazo con error tipado para que un cambio futuro del contrato no registre
  un horario que nunca podría ejecutarse.

**`jobs.schedule` sigue siendo la vía programática.** Un app puede crear,
listar y cancelar horarios en runtime desde WIT (`platform.schedule`); esas
filas nacen con cola y tags propios y no las toca la pasada de archivos. La
diferencia es la fuente: `hooks.json` es declarativo y se sincroniza en cada
deploy; `jobs.schedule` es runtime y persiste hasta que el guest lo cancela.

### Fase 2 — P1.9 Decimal exacto (**bloqueo de contabilidad**, 30–45 días)

Va **antes** de P0.2 si el ERP va a postear asientos. `apply` con submit/cancel
produce GL/SLE; hacerlo sobre `f64` es construir sobre arena.

- Escalar decimal en `Value` (o string canónico) y fieldtype `Decimal`/`Money`.
- Bind/lectura exactos en SQLite (texto o unidades mínimas) y
  `NUMERIC`/`DECIMAL` en Postgres/MySQL.
- Agregados, reportes, validación, bindings TS y formato del Desk.
- Migración documentada de `Currency`.

**Aceptación:** `0.1 + 0.2 = 0.3`; sumas de 10.000 líneas no derivan; redondeo
configurable; ningún importe contable usa `f64`.

#### Implementado (2026-12-02)

Etapa 1 (núcleo y almacenamiento):

- `ferris_core::Value::Decimal(rust_decimal::Decimal)` es el único escalar
  exacto de `Currency`/`Percent`. JSON lo serializa como **string canónico**
  (`"0.1"`, nunca `1E-1` ni un número); un lector genérico lo devuelve como
  `String` y solo la capa tipada lo parsea con `as_decimal`.
- El DDL es `NUMERIC(21,9)` (Postgres), `DECIMAL(21,9)` (MySQL) y **`TEXT`**
  (SQLite). El bind escribe texto decimal y la lectura usa `opt_decimal`
  (`BigDecimal` nativo o texto), nunca `f64`.
- Agregados (`aggregate`, reportes) suman/restan/min/max en `Decimal` y
  serializan string canónico. `Float` sigue siendo un número JSON aproximado.
- Validación exacta de escala, rango y `non_negative`; un valor con más
  decimales que `precision` se rechaza, no se redondea en silencio.
- SQLite guarda la **forma canónica** (`100.00` → `100`) para que igualdad y
  texto almacenado coincidan. Una tabla SQLite ya creada conserva su afinidad
  antigua (`NUMERIC`/`REAL`); se lee de forma tolerante, pero solo una tabla
  nueva nace en `TEXT`. Por la política greenfield **no** hay migración de
  reconstrucción: las bases de datos de desarrollo se recrean y el esquema
  nuevo ya nace exacto.

Etapa 2 (Desk, planner y export):

- El Desk mantiene `Currency`/`Percent` como texto decimal en `FieldValue.text`
  y en el payload (`"100"`, no `100`). El input no usa `parseFloat` para el
  valor guardado; al cargar y al salir del campo se pinta la escala declarada
  (`precision = 2` → `100.00`, `0.10`), y el redondeo de display es el único
  redondeo del cliente. `Float`/`Int` conservan su ruta numérica.
- Los bindings TS se regeneran desde `ferris-desk-core` (`FieldValue.text:
  string`); `exportPayload`, la tabla hija, el import/export masivo y los
  filtros de Query Report envían el string canónico.
- El planner empuja rangos y `ORDER BY` decimales en Postgres/MySQL, donde la
  columna es numérica. En SQLite los deja como `Residual` con
  `ResidualReason::DecimalNotOrderedInSqlite` y los evalúa en Rust, porque
  `TEXT` ordena lexicográficamente (`"10" < "9"`).
- `data.list`, `aggregate`, reportes y la exportación CSV/JSON conservan el
  string canónico; el CSV escribe el decimal sin comillas JSON y sin pasar por
  `f64`. El Desk acepta ese string en `AggregateResult.value` y lo pinta tal
  cual.
- Tests: `0.1 + 0.2 = 0.3`, 10.000 × `0.01 = 100`, escala `100.00`/`0.10` en
  el Desk, igualdad `100.00` contra el `100` almacenado, rango SQLite exacto,
  SQL de pushdown por dialecto y export CSV/JSON exacto.

### Fase 3 — P0.2 `apply` con transición (2–3 semanas)

Depende de Fase 0 (hooks post-commit) y Fase 2 (importes).

- Exponer `set_docstatus_in_tx` como `pub(in crate::engine)`.
- Añadir `submit`/`cancel` (o `transition`) a `op-kind` y a `ApplyKind`; como
  0.4.0 es dev, se puede plegar en 0.4.0 sin arrastrar alias. Si se prefiere
  política estricta, es 0.5.0 + `wit_version` + scaffold + docs.
- `write-disposition.silent` sigue significando «sin reentrada del plugin», no
  «sin hooks».
- Hooks `after-*` una sola vez, tras el commit.

- Referencias de lote (necesarias con series automáticas): `write-op.ref` es
  un handle local; un `create`/`upsert` registra el nombre que realmente
  escribió (incluido el acuñado por la serie) y los `update`/`delete`/
  `submit`/`cancel` posteriores lo resuelven en lugar de `name`. Un op de fila
  existente lleva exactamente uno de `name` y `ref`. Un handle duplicado, vacío
  o desconocido es error tipado; sólo resuelve a ops **anteriores** del mismo
  lote.
- En el cuerpo JSON, `{"$ref": "<handle>"}` se sustituye por el nombre resuelto
  antes de validar/escribir, recursivamente en objetos y arrays (incluidas
  child tables). No se interpretan strings sueltos como referencias; un `$ref`
  desconocido o con miembros extra/no-string es error tipado.
- En el engine el mapa `handle -> name` vive en la transacción
  (`ApplyOp.reference` + `BatchWrites`), así que un fallo revierte también las
  referencias.

**Aceptación:** un `apply` crea factura + GL + SLE + saldo (aunque la serie
acuñe el nombre de la factura dentro de la transacción) y la deja submitted en
una transacción; si falla una línea no queda nada; `cancel` revierte en la misma
transacción; el naming no se quema al revertir; un `$ref`/`ref` inválido
identifica el handle y revierte el lote.

### Fase 4 — P0.3 Declaración masiva (1 semana)

Paralelizable con Fase 1. No necesita WIT nuevo: `schema.declare-doctype` acepta
un array JSON en el mismo `string`.

- Validar el lote completo contra el registry **y contra sí mismo**.
- Registro en staging y publicación en bloque (o DDL idempotente + rollback).
- Presupuesto propio de `describe` configurable (`describe_budget_ms`), con
  techo del operador.

**Aceptación:** 537 DocTypes describen dentro del presupuesto; un DocType
inválido no registra ninguno; el error nombra DocType y campo.

### Fase 5 — P0.5 Entrega duradera de eventos (1–2 semanas)

Depende de Fase 0 (sin fantasmas) y Fase 1 (identidad).

- Outbox en tabla del host, drenaje idempotente, reintentos con backoff y
  dead-letter reprocesable.
- Cola/cupo por app, no por store.
- Métricas: pendientes, entregados, fallidos, descartados.

**Aceptación:** una ráfaga de 10.000 eventos no pierde ninguno; un trap va a
reintento o DLQ; el operador ve y reprocesa la DLQ.

### Fase 6 — P1.6/P1.7/P1.8 Núcleo funcional ERP (5–7 semanas, en paralelo)

- **P1.6 primero, 1–2 días:** que toda construcción no soportada sea
  `RuleError`. Hoy `parent.`, `.length`, `__islocal` desactivan reglas en
  silencio. Después, gramática JS-like y contexto `parent` (8–12 días).
- **P1.8, 5–8 días:** `validate_link` real en batch (respetando
  `ignore_user_permissions` y `Dynamic Link`), `Permission::Select` separado del
  flag de override, `link_filters` en metadata y picker.
- **P1.7, 10–15 días:** `DefaultProvider` (fecha/hora/zona, usuario, tenant),
  defaults en create para todos los DocTypes, `fetch_from` server-side con una
  lectura por campo y autorización del destino.

Nota: P1.8 y P1.7 dependen de Fase 1 para `__user`, y de Fase 2 si tocan
importes.

### Fase 7 — P0.4 Pool de instancias (implementado en `ferris-wasm`)

- Pool opcional por app: `[wasm] instances_per_app = N` (default `1`) es el
  tamaño global; `[wasm.app_instances] <app> = N` y
  `site_config.json` → `plugins.<app>.instances` lo overridean por app. El
  techo del operador es `[wasm] max_instances_per_app` (default `32`) y un
  valor fuera de rango falla el boot, nunca se recorta.
- Selección least-busy con desempate round-robin; una instancia con trap se
  reemplaza sola y las demás siguen sirviendo. `describe()` corre una vez por
  app y se aplica a todas las instancias.
- El outbox sigue entregando exactamente una vez (el claim `pending →
  delivering` es atómico); sólo se relaja el orden por app. Un stream
  (byte-stream o datagram socket) se fija a una instancia al registrarse.
- Contrato multi-réplica: el pool es **por proceso**. Varias réplicas siguen
  necesitando sesiones compartidas, un único scheduler y ningún estado de
  negocio en memoria de invitado.
- `threads` sigue reservado: no hay target Rust que emita un componente
  threaded válido.

**Umbral:** si el objetivo es <5 usuarios concurrentes por app, esto es P1 y va
después de Fase 6.

### Fase 8 — Reportes, presupuestos y migraciones (6–10 semanas)

- **P1.12, 5–8 días:** presupuesto por export (`http_call_budget_ms`,
  `job_call_budget_ms`, `describe_budget_ms`, `lifecycle_budget_ms`); pasar
  `job.timeout` al epoch. Es prerrequisito de P1.11.

  **Implementado (2026-12-02).** `RuntimeConfig` resuelve los cuatro
  presupuestos a ticks (`ferris-wasm/src/budget.rs`); cada export arma el suyo
  en `Plugin::call_in`. `handle-job` usa
  `min(Job.timeout, job_call_budget_ms)` y el techo del operador siempre manda.
  `[wasm]` en `ferris.toml` fija valores y techos
  (`max_*_call_budget_ms`); un valor por encima del techo falla el boot con un
  error que nombra ambos campos. El epoch interrupt se traduce a
  `WasmError::Timeout` (HTTP 504) y el host reconstruye la instancia como ante
  un trap. Tests en `ferris-wasm/tests/budgets.rs` (HTTP 100 ms vs job 2 s,
  job 1 s que expira, `Job.timeout` de 300 s acotado por el techo, describe y
  lifecycle con su presupuesto). **Pendiente:** cuota por app/rol y métricas de
  presupuesto agotado por app (P1.14).
- **P1.11, 12–18 días:** `filters` declarativos en `Report`, pintado en Script
  Report, `PreparedReport` como job real con ruta y resultado paginado.
- **P1.13, 10–15 días:** cursor/keyset en list/export y checkpoint persistido
  para import/export por lotes.

### Fase 9 — Producto y operación (8–12 semanas)

- **P1.10 (hecho)** Client Script: `FormEvent` de campo y fila en el Core,
  `on_field_change`/`on_row_*`, `refresh_field` y `set_field_property` con lista
  blanca; el servidor sigue siendo la autoridad.
- **P1.14 (hecho)** Observabilidad por app: contadores por app/export
  (llamadas, errores, timeouts, traps, duración y espera de lock), gauges de
  pool/in-flight/memoria, `request_id` y `app` en `Path Log`/`API Request Log`,
  `job-id` en `platform.context` y en la línea de cada job, outbox en el
  snapshot y `GET /api/console/metrics` (solo lectura, rol de operador). Las
  queries lentas usan `[database] slow_query_ms` (alias `[db]`, 500 ms por
  defecto) y registran SQL parametrizado + `doctype`. No usa la fachada
  `metrics`/OTel: no está en el grafo de Framework y no se añadió una
  dependencia por unos contadores `AtomicU64`.
- **P1.15 (hecho)** Compatibilidad de DocTypes: `App Version` frente a
  `tab_version`; `Role Profile`/`Module Profile` retirados; `Has Role`
  autoritativo para `Workspace.roles`; reservados completos; campos de
  `User`/`Report`/`Print Format` y `disabled` aplicado en los runners.

---

## 4. Orden recomendado

1. **Fase 0** (1 semana): sin esto, eventos y declaraciones mienten.
2. **Fase 1** P0.1 (1–2 semanas): desbloquea jobs y lifecycle.
3. **Fase 4** P0.3 (1 semana): paralelizable, desbloquea esquemas grandes.
4. **Fase 2** P1.9 (6–9 semanas): obligatorio antes de contabilidad.
5. **Fase 3** P0.2 (2–3 semanas): encima de decimal y hooks correctos.
6. **Fase 6** P1.6/7/8 (5–7 semanas): corrección funcional del ERP.
7. **Fase 5** P0.5 (1–2 semanas): durabilidad de eventos.
8. **Fase 8** (6–10 semanas): reportes, presupuestos y migraciones.
9. **Fase 7** P0.4 (3–4 semanas): sólo si el objetivo de concurrencia lo exige.
10. **Fase 9** (8–12 semanas): producto y compatibilidad.

**Lo que cambiaría del orden propuesto por el usuario:** P1.9 (decimal) sube a
P0 porque P0.2 postea asientos, y P1.6 (fallo silencioso de reglas) y P1.8
(`validate_link` inexistente) entran en la primera tanda funcional: son bugs de
corrección, no mejoras.

---

## 5. Lo que NO haría (confirmado)

- Runtime Python embebido: no resuelve Frappe y multiplica el coste.
- SQL libre para apps WASM: rompe permisos y portabilidad.
- Módulos nativos de ERP: todo lo anterior es genérico.
- Portar la UI de Frappe: formularios genéricos + `form.view`.
- Prometer paridad literal con ERPNext: compatible en datos y flujos.

---

## 6. No verificado

- No se ejecutaron tests, compilación ni bases de datos; todo es lectura.
- No se comprobó la matriz de features en boot ni el DDL físico real de
  `Currency` en SQLite/Postgres/MySQL.
- No se verificaron las cifras externas de ERPNext ni la compatibilidad de sus
  fixtures.
- El checkout de Core auditado fue `feature/desk-solid-i18n` (`d91a8b8`), ya
  mergeado en `develop` (`28928ce`); los paths siguen siendo válidos.
