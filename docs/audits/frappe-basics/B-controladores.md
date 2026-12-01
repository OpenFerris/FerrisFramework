# Auditoría B — Controladores, ORM y scripts (Frappe «basics» vs Ferris)

Alcance: IDs **B1–B7** del checklist. Solo lectura: **no se modificó el repositorio**.
Fuentes: `/tmp/opencode/audit/checklist.md`, `/tmp/opencode/frappe-basics/doctypes__controllers.md`,
`doctypes__customize.md`, `doctypes.md`, y el código de
`/home/stvll/environments/rust/ferris/FerrisCore` y
`/home/stvll/environments/rust/ferris/FerrisFramework`.

## Resumen

**1 Implementado · 4 Parcial · 2 Ausente.**

| Veredicto | IDs |
|---|---|
| Implementado | B3 |
| Parcial | B2, B4, B6, B7 |
| Ausente | B1, B5 |

Ferris comparte con Frappe la idea de un **único camino de escritura** con puntos de
ciclo de vida, pero no la de un controlador como clase. El motor tiene 19
`HookPoint` reales (`FerrisCore/ferris-core/src/hooks/point.rs:73-103`) y los
dispara desde el mismo `DocumentEngine` que usan REST y WIT. Sin embargo:

- **No hay métodos de controlador invocables sobre un documento**: ni
  `/api/method/run_doc_method`, ni `doc.run_method`, ni métodos por DocType. El
  registro `/api/method/{method}` es global (`ferris-api/src/method.rs:1-18`).
- De los 21 hooks de la tabla de Frappe, **faltan `autoname`, `db_insert`,
  `db_update` y `after_delete`** como puntos; `before_save` no corre en insert y
  `on_change` no corre en insert ni en un `db_set` (que no existe).
- Submit **no ejecuta** `before_validate`/`validate`/`on_update`/`on_change`, que
  Frappe sí ejecuta en el submit (la tabla de Frappe no marca `before_save` en
  submit). Cancel tampoco ejecuta `on_change`.
- No hay `db_set` ni endpoint equivalente; una escritura parcial es un `PUT` normal.
- No se generan anotaciones de tipo de controlador; solo existe un generador de
  interfaces TypeScript limitado a los DocTypes compilados en el proceso de la CLI.
- Client Script existe y se ejecuta de verdad, pero **solo al abrir el formulario**,
  no como manejador de eventos de ciclo de vida.

### Respuesta directa a B1/B3/B4

| Operación Frappe | ¿Endpoint Ferris? | Ruta exacta |
|---|---|---|
| `save()` | Sí | `PUT /api/resource/{doctype}/{name}` (o `POST /api/resource/{doctype}` si es nuevo) |
| `submit()` | Sí | `POST /api/resource/{doctype}/{name}/submit` |
| `cancel()` | Sí | `POST /api/resource/{doctype}/{name}/cancel` |
| `amend()` | Sí | `POST /api/resource/{doctype}/{name}/amend` |
| `rename()` | Sí | `POST /api/resource/{doctype}/{name}/rename` |
| `delete()` | Sí | `DELETE /api/resource/{doctype}/{name}` |
| `get_doc()` | Sí | `GET /api/resource/{doctype}/{name}` |
| `db_set()` | **No** | No existe endpoint ni método de motor |
| método de controlador (`doc.metodo()`) | **No** | Solo `POST /api/method/{method}` sobre el registro global; el Desk puede enviar `{doctype,name,doc}` a un método registrado, pero no hay despacho al controlador del DocType |

Registro de rutas: `FerrisCore/ferris-api/src/router/routes.rs:128-166`.
`insert`/`update`/`delete`/`submit`/`cancel`/`rename` del motor:
`ferris-document/src/engine/write/`.

## Matriz

| ID | Feature | Veredicto | Evidencia | API nativa | API WASM | Cableado | Pruebas | Docs | Notas |
|---|---|---|---|---|---|---|---|---|---|
| **B1** | Métodos de controlador personalizados invocables sobre el documento | **Ausente** | No hay controlador ni `run_method`: `ferris-core/src/hooks/point.rs:73-103` solo define puntos; `ferris-api/src/method.rs:1-18` define un registro global; `grep` de `run_doc_method`/`run_method` solo encuentra un comentario (`ferris-document/src/engine/support/hooks.rs:5`) | `POST /api/method/{method}` (`router/routes.rs:192`, `router/methods.rs:15-24`) despacha `MethodRegistry::call`, no un documento. `DocType Action` tipo método envía `{doctype,name,doc}` a ese registro (`ferris-desk-web/src/pages/form/use-form-actions.ts:252-265`; `components/form/FormSidebarExtras.tsx:66-74`) | `data.call-method(name, params)` ejecuta el siguiente handler de la cadena (`ferris.wit:514-519`; `host/imports/data.rs:233-244`); no carga ni invoca un documento | Desk: solo acciones declaradas → `/api/method`; CLI: no | No hay prueba de métodos de controlador. Sí de un `Server Script` API (`ferris-server/src/router/scripts/tests.rs:393`) | `conceptos/controladores.md:6-10` declara que **no** hay clase controlador; `api/metodos-rpc-graphql.md:27-55` lista solo `files.list` y métodos de apps | El workaround es un método global (WASM/Server Script) que recibe `doctype`/`name`/`doc` y relee el documento. No es paridad con `doc.get_full_name()` |
| **B2** | 21 hooks de controlador (`before_insert` … `after_delete`) | **Parcial** | Puntos reales en `hooks/point.rs:73-103`; orden en `engine/support/hooks.rs:8-20`; insert `write/insert.rs:452-459,564-571`; update `write/update.rs:298-320,400-418`; submit/cancel `write/docstatus.rs:100-111,147-152`; rename `write/rename.rs:122-130,227-235`; delete `write/delete.rs:163,88`; after-insert `support/sink.rs:267-273` | No hay endpoint de hooks; se ejecutan dentro de las rutas de documento. Rhai: 10 etiquetas → puntos (`ferris-server/src/router/scripts/mod.rs:64-75`), más `Before Save`/`After Save` instalados también en `BeforeInsert`/`AfterInsert` (`:81-84,106-116`) | WIT `doctype-event` (`ferris.wit:1374-1393`) con 19 puntos mapeados a kebab-case (`ferris-wasm/src/store/hooks.rs:63-86`); los `before-*` abortan, los `after-*` solo observan | Motor y Desk escriben por REST; Server Script se instala al arrancar y al guardar (`scripts/mod.rs:91-149`); CLI no dispara hooks | `ferris-core/src/hooks/tests.rs:8-69` (registro), `:233-260` (19 variantes); `ferris-document/tests/doctype_macro.rs:160` (BeforeInsert); `engine/tests/crud.rs:184` (AfterInsert reentrante), `:534` (autorización antes del hook); sin prueba por cada punto ni de rename | `conceptos/controladores.md:186-197`; `arquitectura/ciclo-de-vida.md:17-38,39-91`; `apps/ciclo-de-vida.md:46-57` | Detalle de los 21 abajo. Faltan `autoname`, `db_insert`, `db_update`, `after_delete`; `before_save` no corre en insert; `on_change` no corre en insert ni en `db_set`; submit omite `before_validate`/`validate`/`on_update`/`on_change`; `BeforeInsert` corre **después** de `validate` |
| **B3** | Crear/cargar documento, `insert`, `as_dict`, campos estándar | **Implementado** | `Document` trait con `insert`/`save`/`delete`/`submit`/`cancel`/`amend` (`ferris-document/src/document/mod.rs:57-77`); CRUD tipado serializa a `Value` y decodifica (`crud.rs:13-22,47-55`); campos de sistema `owner/creation/modified/modified_by/docstatus/...` (`engine/support/perm.rs:477-488`; `engine/support/fields.rs:238`; `ferris-schema/src/registry/standard.rs:40-49`) | `POST /api/resource/{doctype}` y `GET /api/resource/{doctype}/{name}` (`routes.rs:128-133`); `GET/PUT /api/single/{doctype}` (`routes.rs:166`) | `data.write-doc` y `data.get-docs` (`ferris.wit:451-461`); host en `host/imports/data.rs:42-98`; `doc` lleva `name/doctype/owner/docstatus/data` (`ferris.wit:334-340`) | Desk: `ferris-desk-core/src/form/write.rs:40-48` (POST/PUT reales) y `pages/form/use-form-loader.ts:89-90` (GET); CLI no usa la API REST | `ferris-api/src/store/tests/crud.rs:56` (round-trip de campos declarados); `engine/tests/crud.rs:3` (create/update/get/submit/cancel/delete); `ferris-wasm/src/host_impl/tests/docstore.rs:61` (upsert) | `api/recursos.md:25-58`; `apps/data.md:17-30` | `as_dict` es el `Value`/JSON del documento; en Rust tipado se decodifica con serde (`crud.rs:19-22`). Los campos estándar están presentes y se rechazan si el body intenta moverlos |
| **B4** | ORM/consulta y API de documento (`save`, `submit`, `cancel`, `rename`, `delete`, `db_set`, `get_doc`) | **Parcial** | `get`/`list`/`update`/`delete`/`rename`/`set_docstatus` en el motor; `update` mezcla el body y corre hooks (`write/update.rs:255-260,298-320`); `list` con filtros (`ferris-api/src/store/crud.rs:78-118,132-182`); **no existe `db_set`** (grep vacío en ambos repos) | `GET/PUT/DELETE /api/resource/{doctype}/{name}` (`routes.rs:130-133`); `POST .../submit|cancel|amend|rename` (`:146-149`); `POST /api/resource/{doctype}/list` (`:129`); `POST .../aggregate` (`:162-165`); `GET /api/resource/{doctype}` (`:128`) | `data.write-doc` (`create/update/upsert/delete`), `apply-ops`, `rename-doc`, `set-docstatus`, `list-docs`, `count-docs`, `aggregate-docs` (`ferris.wit:451-496`); **no** `db_set`; `call-method` no es ORM de documento | Desk: `form/write.rs:36-73` cubre save/submit/cancel/amend/delete/rename; CLI no | `engine/tests/crud.rs:3` (save/submit/cancel/delete); `engine/tests/runtime.rs:138` (rename + historial); `store/tests/crud.rs:56` (list/CRUD) | `api/recursos.md:37-58,150-178`; `apps/data.md:177-220` | `db_set` ausente; la escritura parcial se hace con `PUT` del documento y **sí** dispara `OnChange`. `get_doc` es `GET`. `rename` solo permite borradores (`write/rename.rs:91-95`) |
| **B5** | Anotaciones de tipo generadas | **Ausente** | No hay anotaciones de controlador. Existe `ferris generate typescript` que emite interfaces desde el registro de DocTypes (`ferris-cli/src/commands/generate.rs:238-284`), pero solo ve los DocTypes compilados en el proceso CLI (`:245-247`; `cli/generate.md:91-101`). El struct tipado `#[doctype]` se escribe a mano; la macro genera la impl, no los campos (`ferris-macro/src/doctype.rs:500-561`) | Solo comando CLI `ferris generate --what typescript`; sin endpoint de runtime | No hay generación de tipos en WIT; `data` es JSON explícitamente (`apps/wit.md:207`) | Desk consume `bindings/*.ts` generados por ts-rs para tipos de transporte, no por DocType; CLI genera `web/src/types/generated.ts` | Sin prueba del generador TypeScript encontrada | `cli/generate.md:59-66`; `apps/wit.md:207` | La feature de Frappe (anotaciones en el fichero del controlador) **no existe**. Lo más cercano son interfaces TS y structs Rust, ambos limitados/manuales |
| **B6** | Client Script y Server Script como extensión | **Parcial** | Server Script: catálogo en contexto de sistema (`scripts/catalog.rs:88-137`), hooks Rhai (`scripts/hook.rs:71-119`), método API (`scripts/method.rs:49-71`); motor Rhai con `doc/get_value/set_value/log/abort` (`ferris-script/src/engine.rs:162-244`). Client Script: módulo blob, sin `eval` (`ferris-desk-web/src/lib/client-scripts.ts:44-58,146-171`) | `GET /api/scripts/client/{doctype}` (`scripts/mod.rs:152-161`); `POST /api/method/script.<script_name>` (`catalog.rs:217-233`); las filas se editan por el CRUD genérico | No hay WIT de scripts; el Server Script es un DocType + hooks del host | Desk: `useClientScripts.ts:135-152` carga y ejecuta una vez por apertura; Server Script se instala en hooks y métodos; CLI no | Server: `scripts/tests.rs:237` (aplica cambios), `:276` (abort detiene escritura), `:318,343` (recarga), `:393` (API con params). Cliente: `client-scripts.test.ts:93-137` solo cubre parseo/fetch y catálogo vacío; **no hay prueba de ejecución de un script no vacío** | `guias/scripts.md:12-16,22-64,107-136,166-196,238-248`; `referencia/paridad-frappe.md:112-113` | Server Script es real y data-driven. Client Script **no es event-driven**: corre al abrir el formulario y no ofrece `before_save`/`validate` de navegador (`scripts.md:62-64`). La doc dice que un error «detiene la escritura» (`:135-136`), falso para hooks posteriores a la escritura (la propia `controladores.md:229-230` lo contradice) |
| **B7** | Document API pública (REST y WASM) para CRUD, lista, count, aggregate, rename, docstatus | **Parcial** | WIT completo (`ferris.wit:451-519`); host delega en el motor con el usuario ambiente (`host/imports/data.rs:27-244`; `host_impl/context.rs:89-99`); lectura autorizada en `host_impl/query.rs:185`; escritura en `host_impl/docstore.rs:271-439` | `GET/POST /api/resource/{doctype}`; `GET/PUT/DELETE /api/resource/{doctype}/{name}`; `POST .../list`; `POST .../submit|cancel|amend|rename`; `POST .../aggregate` (count/sum/avg/min/max); `POST .../restore/{token}`; `GET/PUT /api/single/{doctype}` (`routes.rs:128-166`). No hay `/count` dedicado: count = `aggregate` o `total` de list | `list-docs`, `get-docs`, `write-doc`, `apply-ops`, `count-docs`, `aggregate-docs`, `next-name`, `rename-doc`, `set-docstatus`, `doctype-json`, `field-types`, `get-doctype`, `list-doctypes`, `call-method` (`ferris.wit:451-519`); implementación `host/imports/data.rs:27-244` | Desk: `form/write.rs:36-73`; dashboards usan `POST .../aggregate` (`ferris-desk-web/src/lib/workspaces.ts:247`); CLI no | `host_impl/tests/docstore.rs:89` (count), `:120` (aggregate); `router/tests/workspaces.rs:437` (aggregate); `engine/tests/crud.rs:3`; no hay prueba extremo a extremo WIT→permisos→hooks | `api/recursos.md:10-17,150-178`; `apps/data.md:6-15,56-87,89-149,211-220`; `apps/wit.md:59-67` | Dos defectos: `write-disposition.silent` se ignora en `write-doc` para `create` y `update` (`host/imports/data.rs:72-98`; solo `upsert` lo honra en `:80-87`); `apply-ops` con `delete` llama `delete_via` y **no emite `OnTrash`** (`docstore.rs:356-395` → `write/apply.rs:91-95` → `write/delete.rs:102-112`) |

## B2 — recorrido de los 21 hooks

Leyenda: ✓ se ejecuta; — no se ejecuta; **N/A** no existe el punto.

| # | Hook Frappe | Punto Ferris | Insert | Update | Submit | Cancel | Rename | Delete | Evidencia / nota |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `before_insert` | `BeforeInsert` | ✓ | — | — | — | — | — | `insert.rs:571`; corre **después** de `validate` (568) y antes del INSERT |
| 2 | `before_naming` | `BeforeNaming` | ✓ | — | — | — | — | — | `insert.rs:452-459`; si escribe `name`, el motor no acuña |
| 3 | `autoname` | **N/A** | — | — | — | — | — | — | No hay hook; el naming es metadata (`NamingType::Series/NamingSeries/AutoIncrement/Field/Prompt/Expression/...`, `ferris-schema/src/contract/meta/naming.rs:31-61`) |
| 4 | `before_validate` | `BeforeValidate` | ✓ | ✓ | — | — | — | — | `insert.rs:564`; `update.rs:298`; ausente en `set_docstatus` |
| 5 | `validate` | `Validate` | ✓ | ✓ | — | — | — | — | `insert.rs:570`; `update.rs:319`; ausente en submit/cancel |
| 6 | `before_save` | `BeforeSave` | — | ✓ | — | — | — | — | `update.rs:320`; **no** en insert (`insert.rs` no lo llama) ni en amend a nivel `HookPoint`. Un `Server Script` «Before Save» sí corre en alta/amend porque se instala además en `BeforeInsert` (`scripts/mod.rs:81-84`) |
| 7 | `before_submit` | `BeforeSubmit` | — | — | ✓ | — | — | — | `docstatus.rs:101,111` |
| 8 | `before_cancel` | `BeforeCancel` | — | — | — | ✓ | — | — | `docstatus.rs:102,111` |
| 9 | `before_update_after_submit` | `BeforeUpdateAfterSubmit` | — | ✓* | — | — | — | — | `update.rs:332-341`; *solo si la fila ya estaba enviada y cambió un campo no interno |
| 10 | `db_insert` | **N/A** | — | — | — | — | — | — | No hay punto. El equivalente funcional para virtuales es `VirtualDoctypeProvider::create` (`engine/support/virtual_fields.rs:62-67`) |
| 11 | `after_insert` | `AfterInsert` | ✓ | — | — | — | — | — | `support/sink.rs:272`; en `create` corre tras el COMMIT (`insert.rs:211`); en bulk/apply dentro de la transacción (`insert.rs:309`) |
| 12 | `db_update` | **N/A** | — | — | — | — | — | — | No hay punto; el proveedor virtual tiene `update` (`virtual_fields.rs:66`) |
| 13 | `on_update` | `OnUpdate` | ✓ | ✓ | — | — | — | — | `sink.rs:273` (insert); `update.rs:408` |
| 14 | `on_submit` | `OnSubmit` | — | — | ✓ | — | — | — | `docstatus.rs:148` |
| 15 | `on_cancel` | `OnCancel` | — | — | — | ✓ | — | — | `docstatus.rs:149` |
| 16 | `on_update_after_submit` | `OnUpdateAfterSubmit` | — | ✓* | — | — | — | — | `update.rs:409-411`; misma condición que #9 |
| 17 | `on_change` | `OnChange` | — | ✓* | — | — | — | — | `update.rs:416-418`; *solo si cambió algo no interno; **no** en insert; no hay `db_set` que lo dispare |
| 18 | `before_rename` | `BeforeRename` | — | — | — | — | ✓ | — | `rename.rs:122-130`; metadata `old_name`/`new_name` |
| 19 | `after_rename` | `AfterRename` | — | — | — | — | ✓ | — | `rename.rs:227-235`; solo borradores (`rename.rs:91-95`) |
| 20 | `on_trash` | `OnTrash` | — | — | — | — | — | ✓ | `delete.rs:88`, tras el COMMIT. **No** se emite en el borrado por lote de `apply` (`apply.rs:91-95` llama `delete_via`, que no lo ejecuta) |
| 21 | `after_delete` | **N/A** | — | — | — | — | — | — | No existe `HookPoint::AfterDelete` (`point.rs:73-103`). `OnTrash` es el único punto posterior; los `Server Script` mapean «After Delete» → `OnTrash` (`scripts/mod.rs:62-75`) |

Puntos extra de Ferris que no están en la tabla de Frappe: `AfterSave` y
`BeforeDelete` (`point.rs:77,82`), ambos reales.

### Orden realmente disparado

- **Insert**: `BeforeNaming → BeforeValidate → validate(esquema) → Validate →
  BeforeInsert → INSERT → AfterInsert → OnUpdate`
  (`insert.rs:452-459,564-571,211`; `sink.rs:267-273`).
- **Update**: `BeforeValidate → validate → Validate → BeforeSave →
  [BeforeUpdateAfterSubmit] → UPDATE → AfterSave → OnUpdate →
  [OnUpdateAfterSubmit] → [OnChange]` (`update.rs:298-320,332-341,407-417`).
- **Submit**: `BeforeSubmit → UPDATE → OnSubmit` (`docstatus.rs:100-111,147-152`).
  No corre `before_validate`/`validate`/`before_save`.
- **Cancel**: `BeforeCancel → UPDATE → OnCancel` (`docstatus.rs:100-111,147-152`).
- **Rename**: `BeforeRename → UPDATE → AfterRename` (`rename.rs:122-235`).
- **Delete**: `BeforeDelete → DELETE → COMMIT → OnTrash` (`delete.rs:163,88`).
- **Amend**: delega en el ciclo de insert (`amend.rs:70`), no en `BeforeSave`.

## Hallazgos críticos

1. **B1: no hay métodos de controlador ni API para invocarlos.** El motor solo
   ofrece operaciones fijas (`create`, `get`, `list`, `update`, `delete`,
   `rename`, `set_docstatus`, `amend`) y hooks. `MethodRegistry` es global
   (`ferris-api/src/method.rs:1-18`) y `data.call-method` solo resuelve la cadena
   de overrides (`host/imports/data.rs:233-244`). El patrón posible es declarar un
   `DocType Action` que envíe `{doctype,name,doc}` a un método registrado
   (`use-form-actions.ts:252-265`; `FormSidebarExtras.tsx:66-74`), pero el método
   debe releer el documento; no es `doc.metodo()`.

2. **B2: el conjunto de hooks no cubre los 21 de Frappe.** Faltan
   `autoname`, `db_insert`, `db_update` y `after_delete`; `before_save` no corre
   en insert; `on_change` no corre en insert ni en `db_set` (que no existe). Los
   tres primeros son, en Frappe, operaciones internas que la documentación dice
   no sobrescribir salvo en virtuales; Ferris las sustituye por
   `VirtualDoctypeProvider::{create,update,delete}` (`virtual_fields.rs:62-67`),
   pero **no hay un punto llamado así**. `after_delete` no tiene punto distinto:
   `OnTrash` es el único post-borrado (`scripts/mod.rs:62-64`). Además, el
   `Server Script` data-driven solo ofrece **10 etiquetas** (`Before/After
   Insert`, `Before/After Save`, `Before/After Submit`, `Before/After Cancel`,
   `Before/After Delete`) y no permite enganchar `before_validate`, `validate`,
   `on_change`, naming ni los puntos post-submit/rename
   (`scripts/mod.rs:64-75`). Eso queda para un hook Rust (recompilar) o para el
   export WASM `doctype-event`, que sí cubre 19 puntos (`store/hooks.rs:63-86`).

3. **B2: `BeforeInsert` corre después de la validación de esquema.** En
   `insert.rs:568` se llama `validate(ctx.meta, &document)` y en `:570-571`
   `Validate`/`BeforeInsert`. Un hook que muta un campo en `BeforeInsert` lo hace
   **después** de que el esquema lo haya validado, y el valor mutado se persiste
   sin revalidar. Frappe describe `before_insert` como «before a document is
   prepared for insertion» (tabla de `doctypes__controllers.md:52`), antes del
   naming/validación. La documentación de Ferris lo presenta como «último punto
   antes de escribir» (`arquitectura/ciclo-de-vida.md:22`), coherente con el
   código pero no con Frappe.

4. **B2: submit y cancel omiten puntos que Frappe sí dispara.**
   `set_docstatus` solo ejecuta `BeforeSubmit`/`OnSubmit` o
   `BeforeCancel`/`OnCancel` (`docstatus.rs:100-111,147-152`). La tabla de Frappe
   marca en **Submit** `before_validate`, `validate`, `on_update` y `on_change`
   (`doctypes__controllers.md:55-56,64,68`), y en **Cancel** `on_change`
   (`:68`); `before_save` no se marca en submit. Un DocType que valida en
   `validate` no revalida al enviar: el submit puede aceptar un documento que un
   `save` habría rechazado, y un listener de `on_update` no ve el submit.

5. **B2/B7: el borrado por lote no emite `OnTrash`.**
   `DocumentEngine::delete` ejecuta `OnTrash` tras el COMMIT (`delete.rs:86-89`),
   pero `delete_via` —usado por `apply`— no lo hace (`delete.rs:102-112`;
   `apply.rs:91-95`). Por tanto `data.apply-ops` con un `delete` persiste el
   borrado y se salta el hook post-borrado (y el `Server Script` «After Delete»).

6. **B7: `write-disposition.silent` no se respeta en `create`/`update`.**
   El contrato WIT dice que la disposición decide si los handlers de la app
   reentran (`ferris.wit:401-408`). En `write-doc`, `create` llama
   `docstore_create` y `update` llama `docstore_update` sin mirar
   `op.disposition` (`host/imports/data.rs:72-98`); solo `upsert` la honra
   (`:80-87`). El resultado es un bucle de reentrada para una app que crea o
   actualiza su propio DocType con `silent`.

7. **B4: no existe `db_set`.** No hay endpoint, método de motor ni función WIT
   (`grep -rn "db_set"` sin coincidencias en ambos repos). La escritura parcial
   se hace con `PUT` del documento completo; eso sí dispara `OnChange`
   (`update.rs:416-418`). Es una decisión de diseño defendible (toda escritura
   pasa por hooks y permisos), pero no es paridad con la API de documento de
   Frappe.

8. **B5: no se generan anotaciones de tipo de controlador (ausente).** No hay
   controlador que anotar; la feature de Frappe no existe. Como característica
   adyacente, `ferris generate typescript` genera interfaces desde el registro
   (`generate.rs:238-284`), pero la CLI no carga el catálogo del framework ni las
   apps (`cli/generate.md:91-101`), así que solo cubre los DocTypes compilados en
   ese proceso. Los structs `#[doctype]` se escriben a mano y la macro genera la
   implementación, no los campos (`ferris-macro/src/doctype.rs:500-561`).

9. **B6: Client Script no es el Client Script de Frappe.** Se ejecuta una vez al
   abrir el formulario (`useClientScripts.ts:135-152`) y expone `doc`,
   `get_value`, `set_value`, `refresh`, `call`, `notify`, `log`
   (`client-scripts.ts:44-58`). No hay eventos `before_save`/`validate` en el
   navegador; la doc lo admite (`guias/scripts.md:62-64`). Además, la única
   prueba de ejecución es el caso de catálogo vacío
   (`client-scripts.test.ts:125-137`); no se prueba que un script no vacío se
   importe y ejecute.

10. **Contradicciones de documentación sobre hooks.**
    - `controladores.md:104-106` y `arquitectura/ciclo-de-vida.md:24` dicen que
      `BeforeSave` corre «también en el amend a draft». A nivel `HookPoint` es
      falso: `amend` usa el ciclo de insert (`amend.rs:70`), que no llama
      `BeforeSave`. Solo un `Server Script` con etiqueta «Before Save» corre en
      amend porque se instala en `BeforeInsert` (`scripts/mod.rs:81-84`).
    - `apps/ciclo-de-vida.md:56`, `arquitectura/ciclo-de-vida.md:177` y el propio
      WIT (`ferris.wit:1385`) repiten «amend → before-save/after-save» para el
      evento WASM; el mapeo real de WASM no tiene esa traducción
      (`store/hooks.rs:63-86`) y el insert emite `before-insert`/`created`.
    - `controladores.md:188` y `guias/scripts.md:118` describen `Before Insert`
      como «antes de validar»; el código valida antes (`insert.rs:568` vs `:571`).
    - `guias/scripts.md:135-136` dice «un error detiene la escritura» para los
      scripts de evento; es falso para los `After*`, que corren tras el COMMIT.
      La propia `controladores.md:229-230` lo corrige.
    - El WIT dice que «a create emits only `created`» (`ferris.wit:1387`) pero su
      tabla de la misma página incluye `on-update` (`:1379`) y el código emite
      ambos (`sink.rs:272-273`).

11. **Cobertura de pruebas incompleta para el ciclo de vida.** Hay pruebas del
    registro (`hooks/tests.rs`), de `BeforeInsert`/`AfterInsert`
    (`doctype_macro.rs:160`, `engine/tests/crud.rs:184`), de autorización previa
    a hooks (`crud.rs:534,584`) y de Server Script. **No** hay una prueba que
    recorra los 19 puntos ni que verifique `before_rename`/`after_rename`,
    `on_trash` y `after_delete` (este último no existe). El test de rename
    (`engine/tests/runtime.rs:138`) comprueba historial, no hooks.

12. **La documentación de `/api/method` promete métodos por DocType que no
    existen.** `api/metodos-rpc-graphql.md:6` dice que «un DocType o una app
    pueden publicar métodos». El registro es global y no tiene namespace por
    DocType (`method.rs:113-185`); lo que existe es un `Server Script` API
    (`script.<name>`) o una acción que apunta a un método. Es una ambigüedad que
    puede llevar a esperar `doc.metodo()`.

## No verificado

- **No se ejecutó ningún build, test ni servidor**: la auditoría fue estática.
  Los «Pruebas» de la matriz indican que el archivo/caso existe, **no** que la
  suite esté verde.
- **No se ejercieron los endpoints en vivo** (REST, `/api/method`, WIT), ni se
  comprobó el comportamiento en PostgreSQL/MySQL; los tests citados usan
  `memory_db`/SQLite.
- **No se verificó el orden exacto de Frappe contra su código fuente**: la
  comparación usa la tabla de `doctypes__controllers.md` y la semántica de sus
  descripciones, no una ejecución de Frappe.
- **No se auditó el generador TypeScript ejecutándolo**: solo se leyó
  `generate.rs` y su documentación; no se comprobó el contenido de
  `web/src/types/generated.ts` en un proyecto real.
- **No se revisaron las páginas 0.2** (legado) de FerrisDocs; se usaron las
  páginas actuales.
- **No se auditó la totalidad de `ferris-script`** (límites, errores, SQL de
  Script Report); B6 se limita a la ejecución de Server Script y su API.
