# Auditoría del contrato WIT — expansión de apps, rendimiento y ergonomía

**Fecha:** 2026-11-30  
**Contrato:** `ferris-wasm/wit/ferris.wit` (`ferris:framework@0.4.0`)  
**Alcance:** capacidad de una app WASM para extender el host, coste de las llamadas,
ergonomía del contrato y facilidad para escribir apps.

---

## 1. Inventario

| Interfaz | Funciones | Contenido |
|---|---:|---|
| `types` | — | errores, identidad de cliente, headers, petición HTTP, capacidades, grants, TLS, streams, DNS |
| `data` | **15** | docs, list, list-json, get, write, apply, count, aggregate, naming, rename, docstatus, metadata, fieldtypes, métodos |
| `schema` | **1** | `declare-doctype` con el `DoctypeMeta` completo |
| `io` | **20** | HTTP, TLS, streams, UDP, raw, DNS, publish, notify |
| `platform` | **26** | usuario, permisos, grants, features, config, caché, contexto, log, scheduler, jobs, PKI, procesos |
| `descriptor` | — | rutas, DocTypes, campos, índices, temas, workspaces, métodos, UI, dashboards, widgets, website, assets, config, locales, versión, requisitos |
| **Mundo** | **9 exports** | `describe`, `handle-request`, `doctype-event`, `handle-stream`, `handle-stream-event`, `handle-datagram`, `handle-job`, `ui-asset`, `ui-widget` |

**22 capacidades**: 10 primordiales (rutas, HTTP, docstore, filesystem, config,
schema, scheduler, notificaciones, pubsub, …) y 12 específicas (`http-unrestricted`,
`tls-client`, `tls-server`, `streams`, `streams-listen`, `udp`, `raw-sockets`,
`dns-server`, `process`, `threads`, `overrides`, `pki`). La app declara la capacidad; el
host no tiene tabla de grants aparte.

---

## 2. ¿Puede una app extender el host?

| Necesidad | ¿Cubierta? | Cómo |
|---|---|---|
| Declarar DocTypes, campos, índices, Singles, child tables, virtuales | **Sí** | `descriptor.doctype` (subconjunto) o `schema.declare-doctype` (JSON completo) |
| CRUD, listas, count, aggregate, naming, rename, docstatus | **Sí** | `data.*`; `list-docs-json` para OR/search/gramática del Desk |
| Métodos API y overrides | **Sí** | `descriptor.method` + `data.call-method`; base → apps |
| Rutas HTTP propias y páginas | **Sí** | `descriptor.route`, `handle-request`; website pages |
| UI: formulario propio, dashboards, widgets, páginas | **Sí** | Solo `form.view` como slot de formulario; dashboards/widgets/website completos |
| Temas, workspaces, sidebar, assets JS/CSS | **Sí** | `descriptor.themes/folders/workspaces/assets`; los assets se cargan como módulos same-origin |
| Jobs, cron, cola | **Sí** | `platform.schedule`, `enqueue-job`, `list-schedules`, `handle-job` |
| Config, secretos, caché | **Sí** | `platform.config-*`, secretos operator-owned, `cache-*` |
| Contexto de ejecución, logs, request-id | **Sí** (añadido) | `platform.context`, `platform.log` |
| Ficheros propios | **Sí** | World `/world` vía WASI filesystem cuando el world está montado |
| Red: HTTP, TLS, streams, UDP, raw, DNS | **Sí** | `io.*` + capacidades específicas |
| Procesos, PKI, mTLS | **Sí** | `platform.process-*`, `sign-csr`, `ca-cert`, `revoke-cert` |
| Instalación, migración, desinstalación | **Sí** (añadido) | route-ids reservados `app-install`/`app-migrate`/`app-uninstall` sobre `handle-request` |
| Errores tipados | **Parcial** | variantes de dominio sí; `unsupported`/`unimplemented` se pliegan a `internal` con prefijo (ver §5) |
| Versiones/actividad | **Sí** | Métodos base `data.versions`, `data.restore`, `data.activity` vía `data.call-method` |
| Informes desde WIT | **Parcial** | REST; no hay `report.run` base (recomendación §5) |
| Estado de un job | **Parcial** | `enqueue-job` no devuelve id; no hay `job-status` (recomendación §5) |

**Veredicto:** el contrato es **suficiente para construir una app completa** que
declare datos, API, UI, trabajos, red y ciclo de vida. Los huecos restantes son
de ergonomía/observabilidad, no bloquean la expansión.

---

## 3. Rendimiento

Lo que ya está bien:

- **Lotes**: `apply-ops` es una transacción; `get-docs` evita N llamadas; `count-docs` no materializa filas; `aggregate-docs` hace el trabajo en el host.
- **Paginación**: `query.limit/offset`; `list-docs-json` devuelve el sobre completo y serializa una vez.
- **Caché**: `platform.cache-*` por app, TTL y topes; útil para memoización.
- **Metadatos**: `doctype-json` devuelve la metadata efectiva completa; `field-types` es estática.
- **Límites**: epoch/deadline de wasmtime, presupuesto de operaciones, topes de body, scans y filas.
- **Instancia**: una llamada síncrona por instancia; el host evita carreras con lock y reentrada tipada.

Costes y recomendaciones:

1. **JSON por fila**: `list-docs` construye `doc` por fila con `data` string. Para listas grandes, usar `list-docs-json` (una serialización del sobre) o paginar. Ya está documentado.
2. **Provider virtual síncrono**: una app que hace I/O por fila convierte una página en N+1. El contrato lo documenta; el provider debe cachear/lotes.
3. **Llamadas de proceso/HTTP**: son síncronas y toman la instancia; no lanzar muchas en paralelo desde un mismo guest. Los jobs son la vía para trabajo largo.
4. **Caché en memoria**: no compartida entre réplicas; no usarla para datos durables.
5. **Sin streaming de listas**: para millones de filas, paginar; el WIT no devuelve un cursor. Una futura `list-docs-stream` no es necesaria para el caso actual.
6. **`enqueue-job` sin id**: no se puede correlacionar; añadir `enqueue-job-id`/`job-status` en 0.5.0.

---

## 4. Ergonomía y facilidad de código

Fortalezas:

- **Tipos de descriptor**: `doctype`, `field`, `widget`, `dashboard`, `route`, `config-item`, etc. evitan JSON a mano para la mayoría de la UI.
- **Route-id**: una sola export `handle-request` sirve rutas y métodos; no hay que replicar el router.
- **Dos niveles de datos**: `list-docs`/`get-docs` tipados y `list-docs-json` para lo avanzado.
- **Errores de dominio**: `not-found`, `permission-denied`, `validation-failed`, `conflict`, `rate-limited`, `timeout`.
- **Contexto**: `platform.context` da site/locale/timezone/request-id; `platform.log` evita `println!` y aparece en `tracing`.
- **Ciclo de vida**: hooks de install/migrate/uninstall sin export nuevo; una app antigua sigue cargando.

Puntos ásperos:

1. **Dos caminos de schema**: `descriptor.doctype` (subconjunto) y `schema.declare-doctype` (JSON completo). Es deliberado, pero un campo que no está en `field-config` obliga a cambiar de camino. Documentar la tabla de qué falta en el subconjunto.
2. **Strings JSON**: `doc.data`, `doctype-json`, `list-docs-json`, `call-method`; es el precio de la frontera multi-lenguaje. Los tipos generados (`bindings/`) ayudan en Rust/TS.
3. **`filter` tipado** no expresa OR/search; `list-docs-json` cubre el caso, pero obliga a cambiar de API.
4. **`descriptor.field-config`** no lleva `mandatory_depends_on`, `read_only_depends_on`, `no_copy`, `set_only_once`, `non_negative`, `collapsible*`, `show_title_field_in_link`; se declaran con `declare-doctype`.
5. **Error taxonomy** no distingue `unsupported`; un guest debe buscar el prefijo `unsupported:` en un `internal`.
6. **`enqueue-job`** no devuelve id; no hay estado/consulta.
7. **UI**: solo `form.view`; el resto de slots se descarta con warning (honesto, pero un lector del WIT debe saberlo).
8. **WIT largo** (≈1600 líneas): bien documentado, pero conviene una página de “qué interfaz usar para X” en FerrisDocs (ya existe `apps/wit.md` y `apps/data.md`).

---

## 5. Hallazgos y recomendaciones

### Implementados en esta revisión

| Hueco | Solución |
|---|---|
| Sin contexto (site/locale/timezone/request-id) | `platform.context()` + `execution-context` |
| Sin logging | `platform.log(level,message)`, límites y `tracing` con app |
| Sin consulta avanzada (OR/search) | `data.list-docs-json(doctype, request)` sobre `ListRequest` |
| Sin lifecycle de app | `app-install`/`app-migrate`/`app-uninstall` por `handle-request` |
| Slots de UI falsos | Solo `form.view` se publica; el resto se descarta con warning |
| Sin caché | `platform.cache-*` (memoria por app, TTL/topes) |
| Sin virtuales desde apps | `virtual-call`/`virtual-field` + `count` real |

### Recomendaciones para 0.5.0 (cambios de contrato)

1. **`types.error`**: añadir `unsupported(string)` y `unimplemented(string)`; hoy se responde `internal("unsupported: …")`. Es un cambio de enum, por eso requiere 0.5.0.
2. **Jobs**: `enqueue-job-id` que devuelva id y `job-status(id)`; el actual `enqueue-job` no permite seguimiento.
3. ~~Versiones/actividad~~: **hecho** con los métodos base `data.versions`, `data.restore` y `data.activity`, invocables con `data.call-method`.
4. **Informes**: `report.list`/`report.run` como base methods o WIT directo.
5. **Dependencias de apps**: `descriptor.requires-apps`/orden de carga; hoy solo `requires` de capacidades y `plugin-version`.
6. **`query` tipado**: añadir `search`/`or-groups`/`having` (o mantener `list-docs-json` como la vía avanzada y documentarlo como tal).
7. **Contexto en `/api/method`**: propagar `request-id`/locale a las llamadas de método; hoy puede llegar `none`.
8. **Traducción runtime**: `platform.locale` ya existe; si se quiere `t(key)`, el host debe cargar los catálogos del app y exponer una función; hoy la app traduce con sus propios medios.

Ninguna de estas recomendaciones bloquea la expansión actual; son mejoras de contrato mayor.

---

## 6. Seguridad y límites

- El guest nunca abre un socket, un fichero del host, un proceso ni SQL: el host posee el descriptor, el mount `/world`, los certificados y las consultas. WASI preview 2 aporta reloj, random y stdio; `wasi:filesystem` solo se enlaza con el world montado, así que `std::fs` ve `/world` y nada más. Los sockets no se enlazan.
- Capacidades específicas se declaran; una llamada fuera del grant es `permission-denied`.
- `platform.log` no debe recibir secretos; el host no los redacta (el guest decide el texto).
- `platform.context` no acepta `site` de una cabecera; el site lo fija el host. `locale`/`timezone`/`request-id` sí pueden venir del cliente y se validan.
- Los providers virtuales reciben el documento ya autorizado/redactado; el resultado se redacta otra vez.
- `process` ejecuta dentro del world, sin shell; `ui-asset` es código same-origin de confianza, no sandbox.
- La caché es por app y por proceso; no cruza tenants ni réplicas.

---

## 7. Verificación

- `cargo test --workspace -j 2 -- --test-threads=1` en Core y Framework — **exit 0, 2612 pruebas/doctests, 0 fallos** (incluye `wit_parses` 13/13 y `wit_version` 3/3).
- Desk: `bun run typecheck` y **61 archivos / 591 pruebas**; i18n 3564 claves en/es.
- Tests nuevos: contexto/log, `list-docs-json` con OR/search/paginación/permisos, lifecycle install/migrate/uninstall, filtrado de slots y métodos `data.versions`/`data.restore`/`data.activity`.
- `cargo check --all-targets`, `check-cli`, `cargo fmt` — OK.
- FerrisDocs: `apps/wit.md`, `apps/data.md`, `apps/ui-extensions.md`, `apps/capacidades.md` actualizados; `npm run check` 0 errores/0 warnings y build de 229 páginas.

**Conclusión:** el WIT dispone de las capacidades necesarias para que una app
extienda datos, API, UI, trabajos, red, configuración, caché y ciclo de vida del
host. Las mejoras restantes son de ergonomía/observabilidad y se concentran en
una futura ola 0.5.0; no hay una capacidad de expansión ausente que impida
construir una app completa hoy.
