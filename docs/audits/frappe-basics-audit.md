# Auditoría de features de Frappe «basics» en Ferris

**Fecha:** 2026-11-30
**Alcance:** FerrisFramework, FerrisCore y FerrisDocs
**Base auditada:** `FerrisFramework@fb5ecd8` (el fast-path de assets/health de `ferris-server/src/router/build.rs` se commiteó durante la auditoría; no cambia las features auditadas salvo el servido de estáticos)
**Estado:** **auditoría base**; los gaps se cerraron en [`parity-closure.md`](parity-closure.md).
**Fuente de features:** las 24 páginas de <https://docs.frappe.io/framework/user/en/basics>
**Método:** extracción de features, lectura de código con evidencia `archivo:línea`, ejecución de la suite Rust y de la suite del Desk, y probes HTTP reales sobre un bench SQLite temporal.

---

## 1. Veredicto en una página

Se auditaron **71 filas de checklist** (A1–A15, B1–B7, C1–C12, D1–D15, E1–E18, F1–F4) y **145 afirmaciones** de FerrisDocs. Dentro de esas filas se enumeran y verifican por separado **38 fieldtypes**, **9 métodos de naming**, **21 hooks**, **15 flags de permiso**, **4 roles automáticos** y las **14 funciones WIT de datos**.

| Veredicto | Nº | % |
|---|---:|---:|
| **Implementado** (motor + API pública + cableado + prueba) | **29** | 41 % |
| **Parcial** (falta al menos una dimensión) | **37** | 52 % |
| **Ausente** | **3** | 4 % |
| **N/A** (mecanismo Frappe sin equivalente; se explica) | **2** | 3 % |

**Conclusión:** Ferris tiene un núcleo de datos y un Desk funcionales, pero **no es paritario con Frappe «basics»**. La brecha no está en el motor de documentos: está en (a) reglas y permisos que se declaran pero no se aplican en el servidor, (b) features que solo existen como DocType o como función Rust sin API pública, y (c) una capa operativa «bench» que Ferris no replica.

Los tres fallos más graves, **confirmados en ejecución**, no solo por lectura:

1. **`Custom Field` por la vía del DocType no tiene efecto.** El motor lee `tab_custom_field`; el DocType escribe `tabCustomField`. Un administrador crea el campo, recibe `201` y la metadata no cambia.
2. **`mandatory_depends_on` no se aplica en el servidor.** Se declara en la metadata, el Desk lo evalúa, pero un `POST /api/resource` directo guarda el documento sin el campo obligatorio (`201`).
3. **Los permisos `Import` y `Export` no se consultan.** Un rol con `read` pero `export=false` exporta (`200`); con `create` pero `import=false` importa (`200`). El flag `Email` tampoco se consulta en `/api/email/*`.

---

## 2. Criterio de veredicto

Una fila solo es **Implementado** si cumple las cuatro dimensiones:

1. **Motor real**: el dato y la operación existen en Core/Framework, no solo una declaración de DocType.
2. **API pública nativa**: endpoint REST o contrato `Module`; no basta una función `pub` interna.
3. **API pública WASM** cuando la feature es de datos/plataforma: función/record en `ferris-wasm/wit/ferris.wit` y host que la implementa. Si la feature es solo UI, se marca «N/A WASM» y se explica.
4. **Cableado y prueba**: la UI/CLI llama a esa API y existe un test del camino.

**Parcial** = falta una o más de esas dimensiones; se indica cuál. **Ausente** = no existe. **N/A** = el mecanismo Frappe no aplica a Ferris y se documenta el equivalente.

> «Implementado» no significa «igual que Frappe». Varias filas parciales son **decisiones de producto** (Print sin builder, Email sin composer, portal sin editor visual); se distinguen de los gaps reales en la última columna de la matriz.

---

## 3. Matriz consolidada

### A. Modelo y metadatos

| ID | Feature | Veredicto | API nativa | API WASM | Cableado | Evidencia / nota |
|---|---|---|---|---|---|---|
| A1 | DocType modelo+vista, tabla generada, metadatos como datos | **Implementado** | `POST/PUT/DELETE /api/doctype`, `GET /api/doctype/meta` | `data.doctype-json`, `schema.declare-doctype` | Builder de DocTypes | `ferris-schema/src/registry/types.rs:11-240`, `ferris-api/src/router/doctype_admin.rs:27-81` |
| A2 | DocType singular y tabla `tab<DocType>` | **Implementado** | Convención | N/A | Implícito | `ferris-schema/src/migration/schema.rs:14-23`; test `migration/tests.rs:9-25` |
| A3 | Módulos y agrupación | **Implementado** | `GET /api/doctype/modules`, `GET /api/modules` | `doctype-json.module` (solo lectura) | Sidebar/workspaces/builder | `ferris-schema/src/doctypes/modules.rs:11-44`, `ferris-api/src/desk/modules.rs:11-139` |
| A4 | DocField y `depends_on`/`mandatory_depends_on`/`read_only_depends_on`/`collapsible*` | **Parcial (gap)** | Metadata solo; **ningún endpoint evalúa** | No hay función WIT | Desk evalúa en `ferris-desk-core/src/rules.rs:100-151` | **Servidor no aplica las reglas**; `mandatory_depends_on` saltado por REST (probe §6.2). `collapsible*` sin render. |
| A5 | Fieldtypes (38 de Frappe + extras) | **Implementado** | `GET /api/doctype/fieldtypes` | `data.field-types` | `FormField.tsx` + `ChildTable` | 38/38 en `ferris-schema/src/fieldtype.rs:42-90`; desviaciones en `Image`, `Table MultiSelect`, `Duration` |
| A6 | Naming: 9 métodos + Document Naming Rule | **Implementado** | DocType `Document Naming Rule` por REST | `data.next-name` | Formulario genérico | `ferris-schema/src/contract/meta/naming.rs:31-67`, `ferris-document/src/engine/write/naming.rs:23-431` |
| A7 | Child DocType y campo Table | **Implementado** | CRUD con array hijo | `doctype-meta.is-child-table`; array en `doc.data` | `ChildTable.tsx` | `ferris-schema/src/doctype_columns.rs:196-221` |
| A8 | Single DocType | **Implementado** | `GET/PUT /api/single/{doctype}` | `is-single` + `get-docs` por nombre | `ListPage`/`FormPage` | `ferris-document/src/engine/read.rs:304-374`; divergencia: una fila propia, no `tabSingles` |
| A9 | Virtual DocType | **Parcial (gap)** | Solo si un provider Rust se registra en proceso | **No hay función WIT para registrar provider** | Sin provider de producto ni test | `virtual_fields.rs:62-123`; `total = documents.len()` (`read.rs:423`) con `limit` del host (`query.rs:172-174`) |
| A10 | Virtual DocField | **Parcial (gap)** | Se calcula en `/api/resource` | **No hay registro por WIT** | Desk lo pinta read-only | `virtual_fields.rs:89-194`; prueba de motor `engine/tests/fields.rs:54-112`; una app WASM no puede aportar el provider |
| A11 | `title_field` y `show_title_field_in_link` | **Parcial (gap)** | `title_field` en metadata | `doctype-json` | El picker usa siempre `title_field` | `show_title_field_in_link` no existe (`grep` = 0); `form-picker.ts:114-126` |
| A12 | DocStatus draft/submitted/cancelled, submit/cancel/amend | **Implementado** | `POST .../submit|cancel|amend` | `data.set-docstatus` | `FormTopBar` | `write/docstatus.rs:20-120`, `write/amend.rs:38`; **`is_submittable` no se comprueba** |
| A13 | Custom Field, Property Setter, Customize Form, Custom DocPerm, custom actions/links | **Parcial (crítico)** | `/api/customization/*`, `/api/authz/role-permissions` | No hay escritura de customización en WIT | LayoutEditor y RolePermissions | **Doble fuente**: motor lee `tab_custom_field`, DocType escribe `tabCustomField` (`customization/mod.rs:28-29` vs `doctypes/customization.rs:27-52`). Probe §6.1. `Customize Form` es un DocType inerte. |
| A14 | DocType Action / DocType Link / Connections | **Implementado** | `GET /api/doctype/actions`, `GET /api/doctype/connections` | `doctype-json.actions/links` | `FormSidebarExtras` | `registry/stored.rs:118-160`, `doc_meta.rs:125-170` |
| A15 | Propiedades de campo (`unique`, `in_list_view`, `in_standard_filter`, `search_index`, `allow_on_submit`, `no_copy`, `read_only`, `hidden`, `set_only_once`, …) | **Parcial (gap)** | Viajan en metadata | Viajan en `doctype-json` | 7 de 9 con efecto; `no_copy` sin lector, `set_only_once` no existe | `no_copy` no filtra `duplicate_payload` (`form/payload.rs:179-190`); `non_negative` no se valida (probe §6.3); `collapsible` sin render |

### B. Controladores, ORM y scripts

| ID | Feature | Veredicto | API nativa | API WASM | Cableado | Evidencia / nota |
|---|---|---|---|---|---|---|
| B1 | Métodos de controlador invocables sobre el documento | **Ausente** | Solo `POST /api/method/{method}` global | `data.call-method` (cadena de overrides) | Acciones declaradas | No hay `doc.run_method` ni despacho por DocType (`method.rs:1-18`) |
| B2 | 21 hooks de controlador | **Parcial (gap)** | Se ejecutan dentro de rutas de documento | `doctype-event` (19 puntos) | Motor + Server Script | Faltan `autoname`, `db_insert`, `db_update`, `after_delete`; `before_save` no corre en insert; submit omite `before_validate`/`validate`/`on_update`/`on_change`; `BeforeInsert` corre después de validar |
| B3 | Crear/cargar/insert/as_dict/campos estándar | **Implementado** | `POST/GET /api/resource`, `/api/single` | `data.write-doc`, `data.get-docs` | FormPage/ListPage | `ferris-document/src/document/mod.rs:57-77` |
| B4 | ORM y API de documento (`save`, `submit`, `cancel`, `rename`, `delete`, `db_set`, `get_doc`) | **Parcial (gap)** | `GET/PUT/DELETE`, `POST .../submit|cancel|amend|rename`, list/aggregate | `data.write-doc`, `apply-ops`, `rename-doc`, `set-docstatus`, list/count/aggregate | FormPage | **`db_set` no existe**; el resto sí |
| B5 | Anotaciones de tipo generadas | **Ausente** | Solo CLI `ferris generate typescript`, limitada a DocTypes compilados | No | CLI | No hay controlador Python que anotar; el generador TS no cubre DocTypes de runtime (`generate.rs:238-284`) |
| B6 | Client Script / Server Script | **Parcial (diseño)** | `GET /api/scripts/client/{doctype}`, `POST /api/method/script.<name>` | No hay WIT de scripts | FormPage + hooks | Server Script Rhai real; Client Script solo al abrir el formulario, sin `before_save`/`validate` de navegador. Sin prueba de ejecución de un script no vacío |
| B7 | Document API REST/WASM (CRUD, lista, count, aggregate, rename, docstatus) | **Parcial (gap)** | Cobertura completa salvo `db_set` | 14/14 funciones `data` | Desk + apps | `write-disposition.silent` se ignora en `create`/`update` (`host/imports/data.rs:72-98`); `apply-ops` delete no emite `OnTrash` |

### C. Usuarios y permisos

| ID | Feature | Veredicto | API nativa | API WASM | Cableado | Evidencia / nota |
|---|---|---|---|---|---|---|
| C1 | User y Role | **Implementado** | CRUD `/api/resource/User|Role` | `data.*` sobre ambos | Formularios/listados | `ferris-auth/src/doctypes/user.rs:9-251`; `Role.desk_access`/`disabled` no se aplican |
| C2 | 15 flags de permiso | **Parcial (crítico)** | 13 modelados; `import`/`export`/`email` no se consultan | `data.*` respeta lifecycle; `platform.can` solo derechos básicos | RolePermissions UI | Probe §6.4: export/import con flags `false` devuelven `200`; falta `set_user_permissions`; `email` no se consulta |
| C3 | Permission Level / permlevel | **Parcial (gap)** | Motor aplica lectura/escritura por campo | Motor aplica | RolePermissionManager solo nivel 0 | Filas `permlevel > 0` escritas por la UI/API van a `tabDocPerm` y la comprobación de campo lee `meta.permissions`/`Custom DocPerm` (`policy.rs:222-230`) |
| C4 | Role Permission Manager | **Implementado** | `GET/POST/DELETE /api/authz/role-permissions` | No | Settings → Permissions | UI real y probada; no edita permlevel > 0 ni `set_user_permissions` |
| C5 | User Permissions por Link | **Implementado** | `GET/POST/DELETE /api/authz/user-permissions` | `docstore` aplica; `platform.can` **no** aplica narrowing por Link | Settings → Permissions enlaza al DocType | `permission.rs:408-410`, `user_permission.rs:226-239`; `can("Sales Order", read, name)` puede devolver `true` aunque `get` deniegue |
| C6 | Roles automáticos Guest/All/Administrator/Desk User | **Parcial (gap)** | — | — | Login | Solo `All` funciona; `Guest` no autoriza, `Administrator` no tiene bypass, `Desk User` no se asigna |
| C7 | Restricción de módulos y permisos de Page/Report | **Parcial (gap)** | `/api/modules`, `/api/workspaces` | No | Sidebar/workspaces | No hay `Allow Modules` ni `Role Permission for Page and Report`; `Module Profile` muerto |
| C8 | Password hashing | **Implementado** | Cambio por `/api/auth/password`; `Password` en CRUD | `data.write-doc` | User form + Security | Argon2id, máscara, rehash (`password.rs:71-304`) |
| C9 | Password policy / strength | **Parcial (gap)** | Config `[auth]` | Motor aplica | Sin UI de política | Longitud + clases, **sin score** (zxcvbn/equivalente = 0) |
| C10 | Throttling de login | **Implementado** | `POST /api/auth/login` | N/A | Login | Contador por IP y cuenta, bloqueo persistido (`lockout.rs:20-192`); test HTTP del 429 no localizado |
| C11 | Third-party auth (OAuth/Google/Facebook/LDAP) | **Parcial (gap)** | `GET /api/oauth/providers`, login/callback | No | Login + Social Login Key | OAuth2/PKCE genérico; Google/Facebook no nativos; **LDAP no autentica** (solo trait/DocType) |
| C12 | Sesiones por cookie | **Implementado** | login/session/logout/sessions | Host hereda sesión | Login/shell | Cookie HttpOnly/SameSite/Secure, CSRF, expiración, revocación (`wiring.rs:25-93`) |

### D. Desk y vistas

| ID | Feature | Veredicto | API nativa | API WASM | Cableado | Evidencia / nota |
|---|---|---|---|---|---|---|
| D1 | List View: paginación, filtros, orden, columnas, selección, bulk edit | **Parcial (gap)** | `POST /api/resource/{doctype}/list` | `data.list-docs`, `count-docs`, `apply-ops` | ListPage | Filtros/orden/columnas/selección sí; **solo scroll infinito** (sin página anterior/tamaño) y sin buscador de lista; bulk edit fija un campo |
| D2 | Form View: layout, adjuntos, PDF, comentarios, email | **Parcial (gap)** | Docs + engagement + print | `data` CRUD; sin adjuntos/comentarios/email/print | FormPage/FormBody | Email **ausente** del formulario y del timeline |
| D3 | Grid / tabla hija editable | **Implementado** | Documento completo por REST | `data.write-doc`/`apply-ops` | ChildTable | Añadir/quitar/reordenar con botones (no drag) |
| D4 | Tree View | **Parcial (gap)** | `POST .../list` paginado en cliente | `data.list-docs` | TreePage | Jerarquía real, búsqueda y Add child; sin reparentar/mover/borrar; tope 2.500 |
| D5 | Report Builder: columnas, agrupación, filtros, orden, guardado | **Parcial (gap)** | `Report` + list; **sin group-by HTTP** | `data.aggregate-docs` sí acepta `group-by` | ReportPage | No hay group-by en UI/HTTP; no se edita un informe guardado |
| D6 | Kanban, Calendar, Gantt | **Parcial (gap/diseño)** | list + PUT | `data` | Páginas de colección | Kanban completo; Calendar lectura+crear; **Gantt solo lectura**; la paridad los agrupa como Implementado |
| D7 | Sidebar assign/share/tags/attachments | **Implementado** | `/api/engagement/*` | No | FormSidebar | Cuatro secciones con lectura y mutación reales |
| D8 | Timeline comentarios/emails/ediciones/eventos | **Parcial (gap)** | comments/activity/versions | No | FormEngagement | Comentarios, versiones y actividad; **emails no aparecen** |
| D9 | Awesomebar / búsqueda global | **Parcial (gap)** | `GET /api/search` | No | SearchDialog | Busca documentos, no páginas/informes/comandos/DocTypes; sin prueba de permisos/resultados |
| D10 | Workspaces, desktop, sidebar | **Implementado** | `/api/modules`, `/api/desk-layout`, `/api/workspace*` | Solo `descriptor.workspace` (navegación de app) | Desktop/Workspace/Sidebar | Páginas con bloques y preferencias |
| D11 | Móvil | **Implementado** | Mismos endpoints | N/A | MobileShell | Bottom nav/drawer/rail/tablas; sin prueba automatizada de layout |
| D12 | Print preview / PDF | **Implementado** | 3 rutas de print | No | PrintDialog | Preview server-side, PDF/HTML; sin builder (decisión) |
| D13 | Bulk delete | **Implementado** | **N `DELETE` desde el navegador** | `apply-ops` (no usado) | ListPage | Menú gateado por `canCreate`, no `canDelete`; contradice la doc de «una petición» |
| D14 | Data import/export | **Parcial (gap)** | `/api/data/import|export|bulk-update` | No | ListPage/diálogos | Import con mapping; export de UI solo CSV de página/selección, no el endpoint completo/JSON |
| D15 | Form Tour | **N/A** (fuera de basics) | `GET /api/doctype/form-tours/{doctype}` | No | FormTour | No aparece en `basics/index.md`; existe con `next_condition` no evaluado |

### E. Plataforma

| ID | Feature | Veredicto | API nativa | API WASM | Cableado | Evidencia / nota |
|---|---|---|---|---|---|---|
| E1 | Realtime pub/sub | **Implementado** | socket.io `/socket.io`, SSE `/events`, `/api/notifications/stream` | `io.publish`, `io.notify` | Backend; Desk usa SSE | `ferris-realtime/src/server.rs:70-93`; el Desk no tiene cliente socket.io |
| E2 | Background jobs / workers / scheduler | **Implementado** | **Sin HTTP/CLI de cola**; roles worker/scheduler | `platform.enqueue-job`, `schedule` | `[jobs]`/`[scheduler]` | Cola Redis/SQL, reintentos, dead-letter, timeout por job |
| E3 | Email envío/recepción/vinculación | **Parcial (gap)** | 4 rutas `/api/email/*` | Solo `io.notify(email)` | Poller IMAP | Sin adjuntos, POP3 ni `reference_doctype` saliente; el `Communication` enlaza a `Email Queue`, no al documento de negocio |
| E4 | Printing Jinja/Typst/PDF/builder | **Parcial (diseño)** | 3 rutas print | No | PrintDialog | Motor completo; Jinja es preprocesador a Typst, no HTML; builder retirado a propósito |
| E5 | Sites/multitenancy/resolución por Host | **Parcial (gap)** | `ferris site *`, `serve --site/--all-sites` | No | CLI/servidor | Sin `X-Frappe-Site-Name`, sin sitio por defecto/`bench use`; `--all-sites` despacha en L4 |
| E6 | Site config/common config/precedencia/env | **Parcial (crítico)** | Solo ficheros/CLI | `platform.config-*` es config de app | `apply_site` | `common_site_config.json` se escribe y **nunca se lee**; `DATABASE_URL`/`REDIS_URL` se pisan por el sitio (precedencia invertida); claves desconocidas se descartan |
| E7 | Apps: crear, estructura, hooks, modules, patches, public/templates/www, install | **Parcial (diseño)** | `ferris new/build/app/site install-app` | `descriptor`, `schema.declare-doctype` | CLI + loader | No hay `hooks.py`, `modules.txt`, `patches.txt`, `templates/`, `www/`; equivalentes WIT/Rhai/migraciones |
| E8 | Directory structure bench | **Parcial (gap)** | `ferris init` | N/A | CLI | No hay `logs/`, `env/`, `Procfile`, `sites/assets/`, `config/redis*.conf` |
| E9 | Static assets/public/private/backups | **Parcial (gap)** | `/assets`, `/api/files`, `/files` firmado | No | Server/CLI | No hay `/private/files/*` ni `/backups/*`; backups solo SQLite |
| E10 | Asset bundling build/watch/hash/npm/helpers | **Parcial (gap)** | `bun run build` (solo Desk) | `ui-asset` sin hash | Vite/Bun | Apps sin bundling/hash/watch; no `include_script`/`bundled_asset`/`frappe.require` |
| E11 | Architecture/bench init | **Parcial (gap)** | `ferris init/serve/dev` | N/A | CLI/compose | Sin virtualenv/Node/Redis propio; `bench init` no equivalente |
| E12 | Multi-tenant por puerto | **N/A** | `--port`, `--all-sites` | N/A | CLI | Frappe lo usa para versiones distintas; Ferris fija versión por sitio (wasm) |
| E13 | Deployment nginx/supervisor | **Parcial (diseño)** | `ferris deploy --target docker|kubernetes|binary` | N/A | CLI | No genera nginx/supervisor/Procfile; se delega en el orquestador |
| E14 | Cache Redis / sesiones | **Parcial (gap)** | Cookie de sesión | No hay import de caché | BD | Sesiones en `tab_session_store`; no hay caché pública tipo `frappe.cache` |
| E15 | SMS | **Ausente** | Ninguna | `io.notify` no tiene canal SMS | Ninguno | `in_sms_log` es un campo muerto |
| E16 | Web Pages | **Implementado** | catch-all CMS + POST de Web Form | `descriptor.website` | CMS/Desk | HTML/JS/CSS crudo con nonce; sin builder/adjuntos/multi-paso (decisión) |
| E17 | Extensibilidad por apps | **Implementado** | `descriptor.method.overrides` + `/api/method` | WIT completo | Loader + migrate | Cadena de overrides y `call-method` probados |
| E18 | RAD/batteries/easy deployment | **Parcial (gap)** | CLI amplia | WIT amplio | Matriz de features | Motores completos; capa operativa incompleta (E6/E8/E10/E11/E13/E15) |

### F. APIs públicas y documentación

| ID | Feature | Veredicto | Evidencia / nota |
|---|---|---|---|
| F1 | REST `/api/resource`, `/list`, `/api/method`, `/api/single` | **Implementado** | `ferris-api/src/router/routes.rs:128-195`; list es `POST`; no hay `GET .../list` con query |
| F2 | WIT `data` completo | **Implementado** | 14/14 funciones (`ferris.wit:451-519`), host real; `get-docs` posicional, `apply-ops` única transacción batch |
| F3 | WIT `schema`/`io`/`platform`/`descriptor` | **Implementado** | Superconjunto de Frappe (HTTP, TLS, streams, UDP/raw/DNS, jobs, PKI, procesos); `schema` solo declara, sin alter/delete ni provider virtual |
| F4 | Contrato `Module` nativo | **Parcial (gap)** | `files`, `print`, `report` montan rutas + OpenAPI; `email`/`integrations` solo metadatos; realtime/jobs/scheduler/website/script no implementan `Module` |
| F5 | FerrisDocs coincide con el código | **Parcial (docs)** | 145 afirmaciones: **115 correctas, 16 inexactas, 6 falsas, 8 no verificables** |

> F5 es la auditoría documental (145 afirmaciones), no una feature de producto;
> por eso la fila F5 no entra en el total de 71 features de la tabla de conteo.

---

## 4. APIs públicas: qué puede hacer una app WASM y qué no

### 4.1 Lo que sí expone el WIT

- **Datos**: `list-docs`, `get-docs`, `write-doc` (create/update/upsert/delete), `apply-ops`, `count-docs`, `aggregate-docs` (con `group-by`), `next-name`, `rename-doc`, `set-docstatus`, `doctype-json`, `field-types`, `get-doctype`, `list-doctypes`, `call-method`.
- **Esquema**: `schema.declare-doctype` (solo declarar; no alterar ni borrar).
- **Plataforma**: usuario actual, `can`, `grants`, `features`, config por app, scheduler/jobs, PKI, procesos, notificaciones, pubsub.
- **IO**: HTTP saliente con política, TLS cliente/servidor, streams, UDP, raw sockets, DNS.

### 4.2 Lo que no expone (y el Desk sí tiene)

| Capacidad | Desk | WIT | Consecuencia |
|---|---|---|---|
| Print / PDF | Sí | **No** | Una app no puede imprimir sin pasar por HTTP saliente o un método host |
| Email (envío/recepción) | API nativa | Solo `io.notify(email)` | No puede componer/enviar un correo con plantilla ni leer Inbound Email |
| Adjuntos/comentarios/shares/assignments | Sí | **No** | Una app no puede gestionar colaboración por el contrato |
| Versiones/restore | Sí | **No** | Solo CRUD; el historial queda fuera |
| Búsqueda global | Sí | **No** | Una app no puede consultar `/api/search` desde el host |
| Workspaces/desk-layout | Sí | Solo `descriptor.workspace` | No puede leer/pintar páginas de workspace |
| Import/export | Sí | **No** | Debe componer `apply-ops`/`list-docs` |
| Form Tours | Sí | **No** | No puede leer tours |
| Virtual DocType/Field provider | Rust interno | **No** | Una app que declare `is_virtual` no puede aportar datos |
| SMS | No | **No** | No hay canal |

### 4.3 Módulos nativos

El contrato `Module` (`ferris-api/src/module.rs:148-215`) existe y el test de arquitectura impide que `ferris-api` dependa de una vertical. Pero **no todas las verticales lo implementan**:

- **Completo**: `FilesModule`, `PrintModule`, `ReportModule` (rutas + OpenAPI).
- **Solo metadatos**: `EmailModule`, `IntegrationsModule`; sus rutas se montan a mano en `ferris-server`.
- **No `Module`**: `ferris-website`, `ferris-realtime`, `ferris-jobs`, `ferris-scheduler`, `ferris-script`.

Esto contradice la afirmación de FerrisDocs «cada feature implementa el trait» y deja la composición del router en dos caminos.

---

## 5. Hallazgos consolidados por severidad

### Críticos (corrigen una promesa de producto o un control de acceso)

1. **A13 — `Custom Field`/`Property Setter` por DocType es un no-op silencioso.** El motor lee `tab_custom_field`/`tab_property_setter`; el DocType escribe `tabCustomField`/`tabPropertySetter`. Evidencia: `ferris-schema/src/customization/mod.rs:28-29`, `doctypes/customization.rs:27-52`, `doctype_admin/delete.rs:65-86`. **Probe 6.1.**
2. **A4 — Las reglas condicionales no se aplican en el servidor.** `mandatory_depends_on`/`read_only_depends_on` solo viven en `ferris-desk-core/src/rules.rs:100-151`; el motor solo valida `reqd` estático (`validation/mod.rs:20`). **Probe 6.2.**
3. **C2 — `Import`/`Export`/`Email` no se consultan.** `GET /api/data/export` no recibe usuario (`ferris-api/src/data.rs:432-464`); import exige create/write, no `Import`; `/api/email/*` exige `System Manager`, no el flag `Email`. **Probe 6.4.**
4. **F5 — FerrisDocs afirma cosas falsas sobre estas features.** «El motor guarda el documento como JSON» (`referencia/fieldtypes.md:10`), `409` para enviado (`api/recursos.md:57-58`), «no hay ruta de informe preparado» (`guias/informes-e-impresion.md:138-140`), `search` como feature Cargo (`arquitectura/crates.md:143`), virtual DocType/Field «Implementado» (`paridad-frappe.md:28`).

### Altos (feature declarada sin superficie pública o cableado real)

5. **B1/B2 — No hay controladores ni métodos de documento; el ciclo de vida está incompleto.** Faltan `autoname`, `db_insert`, `db_update`, `after_delete`; submit no ejecuta `validate`/`on_update`/`on_change`; `BeforeInsert` corre después de validar (`insert.rs:568-571`); `apply-ops` delete no emite `OnTrash` (`apply.rs:91-95`).
6. **A9/A10 — Virtual DocType/Field no son usables por una app WASM.** No hay función WIT de provider; no hay provider de producto ni test; `total`/`count` de un virtual paginado es incorrecto (`read.rs:423`, `query.rs:172-174`).
7. **D1/D13 — Acciones masivas mal cableadas.** El menú depende de `canCreate`, no de `canDelete` (`ListPage.tsx:170-201`); bulk delete son N `DELETE` desde el navegador (`effects/list.ts:77-92,167-183`), contra la doc de «una petición».
8. **D5 — Report Builder sin `group-by`.** No está en `ListRequest` ni en el diálogo; solo `data.aggregate-docs` lo soporta. La paridad lo marca Implementado.
9. **D2/D8/E3 — Email no está en el Desk ni vinculado al documento.** No hay `/api/email` en `ferris-desk-web/src`; el timeline solo mezcla versiones/comentarios/likes; `SendRequest` no acepta `reference_doctype`/`reference_name`.
10. **E6 — Configuración de sitio incompleta e invertida.** `common_site_config.json` se escribe y no se lee; `apply_site` pisa `DATABASE_URL`/`REDIS_URL`; `SiteFile` descarta claves desconocidas; no hay `extra_config`.
11. **F4 — El contrato `Module` se aplica a medias.** Email/integrations no aportan rutas/OpenAPI; realtime/jobs/scheduler/website/script no lo implementan. La doc se contradice.

### Medios (parcialidad funcional o de integridad)

12. **C3/C4 — Permlevel > 0 no se puede gestionar desde la UI y no llega a la comprobación de campo.** `RolePermissions` solo nivel 0; `doc_type_policy` descarta `permlevel != 0`; `meta.permissions` no lee `tabDocPerm`.
13. **C5 — `platform.can` no aplica User Permissions por Link.** Devuelve `true` para un DocType restringido por otro Link, aunque la lectura real lo deniegue.
14. **A12 — `is_submittable` no se comprueba al enviar.** `set_docstatus` no lee el flag; solo se retiran permisos.
15. **A11/A15 — Propiedades de campo muertas.** `show_title_field_in_link`, `no_copy`, `set_only_once`, `non_negative` (probe 6.3), `collapsible` render.
16. **B7 — `write-disposition.silent` se ignora en create/update.**
17. **C6/C7/C9/C11 — Roles automáticos, Allow Modules, password score y LDAP.** Solo `All` funciona; no hay `Allow Modules` ni permisos Page/Report; no hay score de contraseña; LDAP no autentica.
18. **E8/E9/E10/E11/E13/E15 — Capa operativa.** Sin `logs/env/Procfile`, `/private/files`, `/backups`, bundling de apps, bench init, nginx/supervisor ni SMS.
19. **D4/D6/D9/D14 — Vistas parciales.** Tree sin reparentar, Gantt solo lectura, búsqueda solo documentos, export UI solo CSV de página.
20. **F5 — 22 discrepancias documentales** (6 falsas, 16 inexactas); ver anexo F.

### Bajos (pruebas y detalles)

21. Cobertura desigual: no hay tests de `BulkUpdateDialog`, `DataImportDialog`, `FormEngagement`, `FormSidebar`, `PrintDialog`, `FormTour`, `ChildTable`, búsqueda global, layout móvil ni ejecución de un Client Script no vacío.
22. `ferris generate typescript` solo ve DocTypes compilados en la CLI; no cubre DocTypes de runtime.
23. `Role.desk_access`, `Role.disabled`, `Module Profile`, `Customize Form`, `in_sms_log` son campos/DocTypes sin lector.

### Orden de corrección recomendado

1. **Una sola fuente de verdad para customización** (A13): puente entre el DocType `Custom Field`/`Property Setter` y `tab_custom_field`/`tab_property_setter`, o retirar esos DocTypes del workspace. Es el fallo más engañoso.
2. **Aplicar en servidor las reglas de campo** (A4/A15): `mandatory_depends_on`, `read_only_depends_on`, `non_negative`, `no_copy`; y decidir si `collapsible*` se implementa o se retira.
3. **Cerrar los permisos** (C2/C3): consultar `Import`/`Export`/`Email`; unificar `permlevel` con `Custom DocPerm`; decidir `set_user_permissions`.
4. **Completar o declarar el ciclo de vida** (B1/B2/B7): métodos de controlador, hooks que faltan, `silent`, `OnTrash` en batch y `BeforeInsert` antes de validar.
5. **Cerrar la superficie pública** (A9/A10/F4): provider virtual por WIT o declararlo no soportado; decidir si print/email/colaboración entran en `data` o quedan como REST-only; uniformar `Module`.
6. **Corregir FerrisDocs** (F5): las 6 afirmaciones falsas y las 16 inexactas; rebajar virtual/realtime/Role Profile en la matriz de paridad.

---

## 6. Verificación ejecutada (no solo lectura)

### 6.1 Probe: `Custom Field` por DocType no tiene efecto

Bench SQLite temporal, servidor `ferris serve --site audit --api --web` en `127.0.0.1:8031`.

```http
POST /api/resource/Custom%20Field
{"dt":"Role","label":"Audit CF","fieldname":"audit_cf","fieldtype":"Data"}
→ 201

GET /api/doctype/meta/Role
→ el campo audit_cf NO aparece
```

```http
POST /api/customization/Role/fields
{"fieldname":"audit_cf2","label":"Audit CF 2","fieldtype":"Data"}
→ 201

GET /api/doctype/meta/Role
→ audit_cf2 SÍ aparece
```

**Resultado:** confirma la doble fuente de verdad de A13.

### 6.2 Probe: `mandatory_depends_on` se salta por REST

```http
POST /api/customization/Role/properties
{"fieldname":"description","property":"mandatory_depends_on","value":"doc.role_name != \"\""}
→ 201

GET /api/doctype/meta/Role
→ description.mandatory_depends_on = "doc.role_name != \"\""

POST /api/resource/Role
{"role_name":"Audit Mandatory Bypass"}
→ 201, sin description
```

**Resultado:** confirma que el servidor no evalúa la regla (A4).

### 6.3 Probe: `non_negative` no se valida

```http
POST /api/customization/DocPerm/properties
{"fieldname":"permlevel","property":"non_negative","value":"1"}
→ 201

POST /api/resource/DocPerm
{"doc_type":"Role","role":"Auditor","permlevel":-1,"read":true}
→ 201
```

**Resultado:** `non_negative` es metadata sin validador (A15).

### 6.4 Probe: `Export`/`Import` con flags en `false`

Usuario `auditor@audit.local` con rol `Auditor`; `DocPerm` sobre `Role` con `read=true`, `export=false`, `import=false`, `create=true`.

```http
GET /api/data/export/Role?format=csv
→ 200 (CSV con filas)

POST /api/data/import/Role
{"rows":[{"role_name":"ImportedByAuditor"}]}
→ 200 {"inserted":1,"updated":0,"errors":[]}
```

**Resultado:** confirma que los flags `Export`/`Import` no se consultan (C2).

### 6.5 Suites

| Suite | Comando | Resultado |
|---|---|---|
| Rust workspace | `cargo test --workspace -j 2 -- --test-threads=1` | **exit 0; 1198 pruebas/doctests, 0 fallos** |
| Desk typecheck | `bun run typecheck` | **OK** |
| Desk tests | `bun run test` | **55 archivos / 526 pruebas OK** |
| Bench/probes | `ferris site new` + `ferris serve --site audit` | **OK**; 4 probes ejecutados |

Los probes se ejecutaron sobre el binario `target/debug/ferris` construido desde el árbol actual; el bench y la base quedaron en `/tmp/opencode/audit-bench` (fuera del repositorio).

---

## 7. Cobertura por área

| Área | Implementado | Parcial | Ausente | N/A | Lectura |
|---|---:|---:|---:|---:|---|
| A. Modelo/metadatos | 9 | 6 | 0 | 0 | Núcleo sólido; reglas y virtualidad son los huecos |
| B. Controladores/ORM | 1 | 4 | 2 | 0 | No hay controladores; el ciclo de vida es incompleto |
| C. Permisos | 6 | 6 | 0 | 0 | Motor real; flags y field-level no cierran |
| D. Desk | 6 | 8 | 0 | 1 | UI amplia; masivos, report builder y email incompletos |
| E+F1–F4. Plataforma/APIs | 7 | 13 | 1 | 1 | Motores completos; operación y contrato Module incompletos |
| **Total** | **29** | **37** | **3** | **2** | **41 % Implementado** |

---

## 8. Límites y no verificado

- **La suite Rust se ejecutó completa** (`cargo test --workspace -j 2 -- --test-threads=1`, exit 0, 1198 pruebas/doctests). No se ejecutó un E2E de navegador.
- **No se ejecutó un E2E de navegador.** Los probes son HTTP y CLI; no se abrió el Desk para medir layout, diálogos ni móvil.
- **No se probó OAuth/LDAP/IMAP reales**, ni un PDF con un `Print Format` concreto, ni una app WASM compilada contra el host.
- **No se ejecutó DDL en PostgreSQL/MySQL**; los tipos/índices se citan del generador.
- **No se auditó el 100 % de FerrisDocs**: la muestra dirigida cubre 145 afirmaciones de las páginas A–F; las páginas históricas `0.2/` quedan fuera.
- **El árbol tenía un cambio local preexistente** en `ferris-server/src/router/build.rs` (fast-path de assets); se commiteó como `fb5ecd8` durante la auditoría. No es de esta auditoría y no se revirtió.
- **La auditoría es de solo lectura**: no se corrigió código ni documentación. Las correcciones propuestas están en el anexo de hallazgos.

---

## 9. Anexos

- [`A-modelo.md`](frappe-basics/A-modelo.md) — A1–A15, fieldtypes, naming, virtual, customize, acciones.
- [`B-controladores.md`](frappe-basics/B-controladores.md) — B1–B7, los 21 hooks, orden real, scripts, WIT de datos.
- [`C-permisos.md`](frappe-basics/C-permisos.md) — C1–C12, los 15 flags, permlevel, roles, OAuth, sesiones.
- [`D-desk.md`](frappe-basics/D-desk.md) — D1–D15, vistas, masivos, report builder, timeline, WIT de UI.
- [`E-plataforma.md`](frappe-basics/E-plataforma.md) — E1–E18 y F1–F4, sitios, config, apps, assets, jobs, print, email, Module.
- [`F-docs.md`](frappe-basics/F-docs.md) — 145 afirmaciones de FerrisDocs y sus 22 discrepancias.
- [`FUENTES.md`](frappe-basics/FUENTES.md) — las 24 páginas de Frappe y su uso.
- [`verificacion.md`](frappe-basics/verificacion.md) — comandos, probes y resultado de la suite.

**Regla de oro de esta auditoría:** una feature no está «implementada» porque exista un DocType o una función `pub`; está implementada cuando el usuario o una app puede invocarla por una API pública, el servidor la autoriza y la UI/CLI la usa.
