# Auditoría del contrato WIT — expansión de apps, rendimiento y ergonomía

**Fecha:** 2026-11-30  
**Contrato:** `ferris-wasm/wit/ferris.wit` (`ferris:framework@0.4.0`)  
**Base:** `FerrisFramework@5a55add`, `FerrisCore@71f53e4`, `FerrisDocs@fe33551`  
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
| `platform` | **28** | usuario, permisos, grants, features, config, caché, contexto, log, scheduler, jobs, PKI, procesos |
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
| Errores tipados | **Sí** | `unsupported`/`unimplemented` tipados; el sentido guest→host aún los pliega a `internal` (nota §5) |
| Versiones/actividad | **Sí** | Métodos base `data.versions`, `data.restore`, `data.activity` vía `data.call-method` |
| Informes desde WIT | **Sí** | métodos base `report.list`/`report.run` |
| Estado de un job | **Sí** | `enqueue-job-id` + `job-status` con propiedad por app |
| Consulta tipada OR/search | **Sí** | `query.search` y `query.or-groups`; `list-docs-json` para lo avanzado |
| Dependencias entre apps | **Sí** | `descriptor.requires-apps`, orden topológico, ciclos/ausencias fatales |
| Contexto en `/api/method` | **Sí** | cabeceras de contexto propagadas, sin cookies/authorization |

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

### Implementado en esta revisión (0.4.0)

| Recomendación | Estado |
|---|---|
| `types.error` con `unsupported`/`unimplemented` | **Hecho** (host→guest tipado; guest→host aún se pliega a `internal`) |
| `enqueue-job-id` + `job-status` | **Hecho**, con ownership `<app>.<job>` |
| `report.list`/`report.run` | **Hecho** como métodos base |
| Dependencias/orden entre apps | **Hecho**: `requires-apps`, orden topológico, ciclos y ausencias fatales |
| `request-id`/locale en `/api/method` | **Hecho**: allowlist de cabeceras de contexto |
| `query` tipado con OR/search | **Hecho**: `search` + `or-groups`; `list-docs-json` para lo avanzado |
| Versiones/restauración/actividad | **Hecho**: métodos base |

### Pendiente / opcional

1. **Traducción runtime**: `platform.locale` ya existe y los catálogos de la app viven en `locales/`; una función `t(key)` del host es opcional y no bloquea la expansión. La app puede traducir con su propio catálogo.
2. **Guest→host 501**: el host tipa `unsupported`/`unimplemented` hacia el guest; en sentido inverso el bridge aún los pliega a `internal`. No hay una variante en `ferris_core::Error` que renderice 501.
3. **Export de informes**: `report.run` cubre ejecución; la exportación sigue en REST.
4. **`enqueue-job`**: se conserva por compatibilidad; la vía nueva es `enqueue-job-id`.

Las capacidades de expansión están cubiertas; lo que queda es una mejora opcional de traducción/errores guest→host.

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

- `cargo test -p ferris-wasm -p ferris-cli -p ferris-server` y `cargo test -p ferris-report --features http` — **742 pruebas, 0 fallos**; `wit_parses` 13/13 y `wit_version` 3/3.
- La suite completa de Core+Framework se ejecutó en la ronda anterior (2612 pruebas/doctests, 0 fallos); la ronda final de cierre se lanzó después de estos cambios y se registra en el log de verificación.
- Desk: `bun run typecheck` y **61 archivos / 591 pruebas**; i18n 3564 claves en/es.
- Tests nuevos: contexto/log, `list-docs-json` con OR/search/paginación/permisos, lifecycle install/migrate/uninstall, filtrado de slots y métodos `data.versions`/`data.restore`/`data.activity`.
- `cargo check --all-targets`, `check-cli`, `cargo fmt` — OK.
- FerrisDocs: `apps/wit.md`, `apps/data.md`, `apps/ui-extensions.md`, `apps/capacidades.md` actualizados; `npm run check` 0 errores/0 warnings y build de 229 páginas.

**Conclusión:** el WIT dispone de las capacidades necesarias para que una app
extienda datos, API, UI, trabajos, red, configuración, caché y ciclo de vida del
host. Las mejoras restantes son de ergonomía/observabilidad y se concentran en
una futura ola 0.5.0; no hay una capacidad de expansión ausente que impida
construir una app completa hoy.
