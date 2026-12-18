# Auditoría A — Modelo y metadatos (A1–A15)

**Alcance:** solo lectura del código; no se modificó ningún repositorio.

**Leyenda de rutas**

| Prefijo | Ruta real |
|---|---|
| `core/` | `/home/stvll/environments/rust/ferris/FerrisCore` |
| `fw/` | `/home/stvll/environments/rust/ferris/FerrisFramework` |
| `docs/` | `/home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs` |

Los números de línea son los leídos en esta sesión. No se ejecutó ningún `cargo`/`bun` (regla de contenedor + prohibición de modificar): **todas las pruebas se citan por lectura del fuente, no por ejecución**.

---

## Resumen (tabla de conteos)

| Veredicto | Nº | IDs |
|---|---:|---|
| **Implementado** | 9 | A1, A2, A3, A5, A6, A7, A8, A12, A14 |
| **Parcial** | 6 | A4, A9, A10, A11, A13, A15 |
| **Ausente** | 0 | — |
| **N/A** | 0 | — |

Lectura corta: el modelo columnar, naming, child/single, docstatus y actions/links son de producto completo. Los huecos reales son (a) las reglas `*_depends_on` y varias propiedades de campo que solo existen en el Desk o en ninguna parte, (b) el Virtual DocType, que no tiene superficie pública ni prueba, (c) el Virtual DocField, que funciona pero cuyo provider solo se registra desde Rust (ningún plugin WASM puede), (d) la doble fuente de verdad de `Custom Field`/`Property Setter`, y (e) `show_title_field_in_link`, que no existe como propiedad.

---

## Matriz

> «API nativa» = ruta REST de `core/ferris-api/src/router/routes.rs`. «API WASM» = contrato WIT de app `fw/ferris-wasm/wit/ferris.wit` (la fachada `ferris-desk-wasm` es interna de la SPA y se cita aparte cuando aplica).

| ID | Feature | Veredicto | Evidencia engine | API nativa | API WASM | Cableado | Pruebas | Docs | Notas |
|---|---|---|---|---|---|---|---|---|---|
| **A1** | DocType = modelo+vista, tabla generada, metadatos como datos | **Implementado** | `DoctypeMeta`/`FieldMeta`: `core/ferris-schema/src/registry/types.rs:11-240`. DDL por campo: `core/ferris-schema/src/doctype_columns.rs:223`. Metadatos como documentos de `DocType`: `core/ferris-document/src/doctypes/store.rs:1-46`. | `POST /api/doctype`, `PUT`/`DELETE /api/doctype/{name}`, `GET /api/doctype/meta/{doctype}` (`core/ferris-api/src/router/routes.rs:167-177`; handlers `router/doctype_admin.rs:27-81`, `router/doctype.rs:43`). | `data::doctype-json` (`ferris.wit:498-504`, host `host/imports/data.rs:204`) y `schema::declare-doctype` (`ferris.wit:533-542`). | `fw/ferris-desk-web/src/components/settings/DocTypeBuilder.tsx:70` montado en `pages/SettingsPage.tsx:110`; `ferris generate schema/typescript` (`fw/ferris-cli/src/commands/generate.rs:26-38`). | `core/ferris-api/src/doctype_admin.rs:259` (`an_admin_creates_a_doctype_with_real_columns`), `:299` (no-admin), `:311` (reservado/duplicado), `:330` (hijo), `:405` (columna nullable); `core/ferris-schema/src/doctype_columns/tests.rs:186` (`create_statements_build_parent_and_child_tables`); `core/ferris-schema/src/migration/tests.rs:299` (`a_migration_creates_exactly_the_engines_table`). | `docs/conceptos/doctypes.md:87-105`, `docs/api/doctype-builder.md`, `docs/arquitectura/modelo-de-datos.md:93-108`. | El registro compilado gana: `PUT /api/doctype` rechaza un DocType no `custom` (`router/doctype_admin.rs:179-185`). La metadata completa viaja en `meta_json` (blob), no en columnas: ver hallazgo H6. |
| **A2** | DocType singular y tabla `tab<DocType>` | **Implementado** | `document_table()` elimina espacios y exige `[A-Za-z0-9_]`: `core/ferris-schema/src/migration/schema.rs:14-23`. | N/A (convención de almacenamiento; no hay endpoint propio). | N/A. | Implícito en toda ruta y en el builder (`GET /api/doctype/modules` no interviene). | `core/ferris-schema/src/migration/tests.rs:9-25` (`ToDo`→`tabToDo`, `To Do`→`tabToDo`, rechazo de inyección). | `docs/conceptos/doctypes.md:19`, `docs/arquitectura/modelo-de-datos.md:12-33`. | La singularidad es convención, no se valida (igual que Frappe). |
| **A3** | Módulos y agrupación | **Implementado** | `DoctypeMeta.module` (`registry/types.rs:15`); DocType `Module Def` (`core/ferris-schema/src/doctypes/modules.rs:11-44`). | `GET /api/doctype/modules` (`routes.rs:176`, `router/doctype_admin.rs:123`) y `GET /api/modules` (`routes.rs:197`, `core/ferris-api/src/desk/modules.rs:11-139`). | Solo lectura vía `data::doctype-json` (`DynMeta.module`, `core/ferris-schema/src/contract/meta/dyn_meta.rs:14-16`); `doctype-meta` no lleva `module` (`ferris.wit:443-449`). | Sidebar/workspaces: `fw/ferris-desk-web/src/app/sidebar.tsx`, `pages/WorkspacePage.tsx`; selector de módulo en el builder. | `core/ferris-schema/src/doctypes/tests.rs:11-29` (todo DocType declara módulo conocido); **sin test dedicado** de `desk/modules.rs`. | `docs/conceptos/doctypes.md:20-21`, `docs/frontend/desk.md`. | Los módulos no agrupan directorios de código (eso es del monorepo Rust, no del producto). |
| **A4** | DocField y `*_depends_on` | **Parcial** — falta enforcement de servidor; `collapsible*` sin render | Declaración y round-trip: `core/ferris-schema/src/registry/types.rs:177-240` (`depends_on:186`, `collapsible*:217-218`, `mandatory_depends_on:219`, `read_only_depends_on:220`). Evaluación **solo cliente**: `fw/ferris-desk-core/src/rules.rs:100-151`. El motor solo valida `reqd` estático: `core/ferris-document/src/validation/mod.rs:20`. | Los valores viajan en `GET /api/doctype/meta/{doctype}` (`DynField`, `core/ferris-schema/src/contract/meta/field.rs:50-84`), pero **ningún endpoint los evalúa**. | No hay función WIT. La SPA evalúa con su propia fachada: `eval_rule` (`fw/ferris-desk-wasm/src/lib.rs:32-35`) llamada desde `fw/ferris-desk-web/src/pages/form/use-form-actions.ts:231-248`. | Builder: `components/settings/FieldEditor.tsx:175-230`; formulario: `use-form-actions.ts:243-248`; formulario/validación: `fw/ferris-desk-core/src/form/layout.rs:445-480`. | `fw/ferris-desk-core/src/rules.rs:560-597`; corpus de paridad `fw/ferris-desk-core/tests/corpus.rs:66-117`; layout `.../form/layout/tests.rs:131-160`. | `docs/conceptos/campos-y-fieldtypes.md:33-43` es correcto (dice que es del Desk); `:59` atribuye efecto visual a `collapsible*`, que no existe. | `depends_on`, `mandatory_depends_on` y `read_only_depends_on` se pueden saltar con un `POST /api/resource` directo. `collapsible_depends_on` tiene evaluador pero ningún componente lo consume (grep en H8). |
| **A5** | Fieldtypes | **Implementado** | Lista canónica de 47 nombres: `core/ferris-schema/src/fieldtype.rs:42-90`; no almacenados `:102-112`; normalizador `:151-176`. Validación por tipo: `core/ferris-document/src/validation/mod.rs:38-61`. Columna por tipo: `core/ferris-schema/src/doctype_columns.rs:78-140`. | `GET /api/doctype/fieldtypes` (`routes.rs:175`; `router/doctype_admin.rs:104-116`). | `data::field-types` (`ferris.wit:506-508`; host `host/imports/data.rs:209`). | `FormField.tsx:288-405` (switch completo) + `ChildTable.tsx` + layout. Detalle en §A5. | `core/ferris-schema/src/fieldtype.rs:242-252` (los 38 documentados por Frappe); `:255-301`; `core/ferris-schema/src/doctype_columns/tests.rs:34`. | `docs/referencia/fieldtypes.md`, `docs/conceptos/campos-y-fieldtypes.md`. | Cobertura 38/38 + 9 extras. Desviaciones de semántica en `Image`, `Table MultiSelect`, `Duration` (ver §A5). |
| **A6** | Naming (9 métodos) + Document Naming Rule | **Implementado** | Enum de 10 variantes: `core/ferris-schema/src/contract/meta/naming.rs:31-67`; resolución `:76-82`. Acuñación: `core/ferris-document/src/engine/write/naming.rs:23-116`. Patrones: `naming/pattern.rs:9-285`. Amend: `naming/amend.rs:17-62`. DNR: `engine/write/naming.rs:169-431`. Detalle en §A6. | `next-name` no es REST, pero la DNR es el DocType `Document Naming Rule`, servido por `/api/resource/Document Naming Rule` (registro `core/ferris-api/src/doctypes/registry.rs:40,68`); `naming_type` viaja en `meta`. | `data::next-name` (`ferris.wit:482-484`) para asignar series; declaración completa vía `schema::declare-doctype`; lectura vía `doctype-json`. | DocType `Document Naming Rule` en el workspace Data (`core/ferris-schema/src/workspaces.rs`/`ferris-api/src/workspaces.rs:36`) → lista/formulario genéricos. `naming_series` editable por property setter (`fw/.../LayoutSettings.tsx:72`). **No** hay selector de `naming_type` en el builder. | `core/ferris-document/src/engine/tests/naming.rs:3-304` (9 de 10 en engine; `ExpressionOldStyle` y `Random` solo a nivel de formateador), `naming/tests.rs:8-172`, `naming/amend.rs:100-145`. | `docs/conceptos/naming.md` (exacto). | Prioridad real: `BeforeNaming` → DNR → `naming_type` (`engine/write/insert.rs:452-460`, `naming.rs:28-34`). Child no usa DNR (`naming.rs:28`). |
| **A7** | Child DocType y campo Table | **Implementado** | `child_table_columns()` con `parent/parenttype/parentfield/idx`: `core/ferris-schema/src/doctype_columns.rs:196-221`; filas hijas por transacción en `engine/write/insert.rs` / `engine/read.rs`. | CRUD normal sobre `/api/resource/{doctype}` con el array de hijos en el body; `GET /api/doctype/meta` expone `is_child_table`. | `doctype-meta.is-child-table` (`ferris.wit:443-449`); el array viaja dentro de `doc.data` (`ferris.wit:332-340`). | `fw/ferris-desk-web/src/components/form/ChildTable.tsx`; layout del formulario. | `core/ferris-document/src/engine/tests/crud.rs`, `typed.rs`; `core/ferris-schema/src/doctype_columns/tests.rs`. | `docs/conceptos/doctypes.md:139`, `docs/arquitectura/modelo-de-datos.md:79-91`. | Los hijos se leen de una tabla real, nunca de un blob (`doctype_columns.rs:196-201`). |
| **A8** | Single DocType | **Implementado** | `get_single`/`save_single` con materialización perezosa: `core/ferris-document/src/engine/read.rs:304-374`; nombre = nombre del DocType (`registry/types.rs:288-290`). | `GET` / `PUT /api/single/{doctype}` (`routes.rs:166`; `router/resource.rs:185-205`). | No hay función dedicada; `doctype-meta.is-single` (`ferris.wit:448`) + `get-docs(doctype, [doctype])` por la convención de nombre. | `pages/ListPage.tsx:209` pinta `FormPage` para un Single; `lib/list-views.ts:92-127`; `FormTopBar.tsx:171,263`. | `core/ferris-api/src/router/tests/document_routes.rs:5-70` (GET/PUT y `POST`→405); `core/ferris-document/src/engine/tests/single.rs`. | `docs/conceptos/doctypes.md:138`, `docs/arquitectura/modelo-de-datos.md:114-127`. | Se guarda como **una fila** de `tab<DocType>` (no `tabSingles`): divergencia de almacenamiento deliberada, misma API. |
| **A9** | Virtual DocType | **Parcial** — motor sí; sin superficie pública, sin cableado, sin prueba, `total/count` incorrectos | Trait y registro: `core/ferris-document/src/engine/support/virtual_fields.rs:62-123`; despacho CRUD/list: `engine/read.rs:262-274,411-428`, `engine/write/insert.rs:158-172`, `update.rs:22`, `delete.rs:42`, `apply.rs:31`. | `/api/resource/*` funciona **si** un provider Rust está registrado en proceso; **no hay endpoint para registrarlo**. | **No existe** ninguna función WIT (`grep -n "virtual" fw/ferris-wasm/wit/ferris.wit` → solo un comentario en `:501`). `schema::declare-doctype` aceptaría `is_virtual`, pero el guest no puede aportar el provider → error tipado en cada lectura. | Solo affordance: `offers_create` devuelve `false` (`core/ferris-schema/src/contract/meta/dyn_meta.rs:225-252`). Ningún vertical del repo registra uno (`grep -rn register_virtual_doctype` → solo definición y re-exports). | **Ninguna** (`grep -rn register_virtual_doctype` no devuelve test). | `docs/conceptos/doctypes-virtuales.md` es honesto (registro Rust); `docs/referencia/paridad-frappe.md:28` lo marca **Implementado**, lo que contradice el código. | `list` devuelve `total = documents.len()` (`read.rs:423`) mientras el host fija `limit` (`host_impl/query.rs:172-174`): un provider que pagina hace que `count-docs` y el total de la lista sean el tamaño de página. Ver H4. |
| **A10** | Virtual DocField | **Parcial** — falta la dimensión WASM: un plugin no puede registrar el provider | Registro y resolución: `core/ferris-document/src/engine/support/virtual_fields.rs:89-94,142-170`; rechazo de escritura `:178-194`. | El campo viaja en `GET /api/doctype/meta` (`field.rs:22-30`) y se calcula en cada lectura de `/api/resource`, incluidas las tablas hijas virtuales. | **No hay registro por WIT**; `doctype-json` incluye `virtual` (`ferris.wit:498-504`) y `declare-doctype` lo acepta, pero el provider ha de venir de `register_virtual_field` (Rust). Un guest que declare el campo obtiene `VirtualFieldProviderMissing` en la primera lectura (`virtual_fields.rs:158-165`). | Desk: el campo se pinta de solo lectura (`fw/ferris-desk-core/src/form/layout.rs:304`) y se excluye del payload (`fw/ferris-desk-core/src/form/payload.rs:163-168`). | `core/ferris-document/src/engine/tests/fields.rs:54-112` (`a_virtual_field_is_computed_on_read_and_read_only_on_write`; cubre tabla hija virtual). | `docs/conceptos/campos-virtuales.md`, `docs/referencia/paridad-frappe.md:28` («Implementado»). | La funcionalidad es real para un host Rust; el modelo de extensión del producto (apps WASM) no la alcanza. Es el mismo límite que A9, pero aquí sí hay motor, cableado y prueba. |
| **A11** | `title_field` / `show_title_field_in_link` | **Parcial** — `title_field` sí; el toggle no existe | `title_field` en `registry/types.rs:52`; property setter `core/ferris-schema/src/customization/properties.rs:143`; se usa en Connections (`core/ferris-api/src/doc_meta.rs:133-135`). **`show_title_field_in_link`: 0 ocurrencias** en los tres repos (`grep -rn show_title_field_in_link`). | `GET /api/doctype/meta/{doctype}` (`DynMeta.title_field`). | `doctype-json`. | El picker de Link usa **siempre** el `title_field` del destino: `fw/ferris-desk-web/src/lib/form-picker.ts:114-126`; lista `lib/collection-meta.ts:92`; ajustes `LayoutSettings`/`form-settings.ts:17`. | `core/ferris-schema/src/customization/tests/mod.rs:56,82`; `fw/ferris-desk-web/src/lib/form-settings.test.ts:30-71`. | `docs/api/metadatos.md:27` menciona `title_field`; no documenta el toggle. | El comportamiento de Frappe ("mostrar Title en Link") está siempre activo cuando hay `title_field`; falta el interruptor por DocType. |
| **A12** | DocStatus draft/submitted/cancelled, submit/cancel/amend | **Implementado** | `set_docstatus` transaccional: `core/ferris-document/src/engine/write/docstatus.rs:20-120`; amend: `engine/write/amend.rs:38`; bloqueo post-submit: `engine/support/fields.rs:188-225`. | `POST /api/resource/{doctype}/{name}/submit`, `/cancel`, `/amend` (`routes.rs:146-149`). | `data::set-docstatus` (`ferris.wit:491-496`; host `host/imports/data.rs:184`). | `FormTopBar.tsx:147-231` (acciones y `can_*`). | `core/ferris-document/src/engine/tests/crud.rs:4-64`; `amend.rs:100-145`; `settings`/`allow_on_submit` en `engine/tests/permissions.rs:450-537`. **No hay test de las rutas REST** (`grep submit\|cancel\|amend router/tests/document_routes.rs` → vacío) ni de `set-docstatus` por WIT. | `docs/conceptos/docstatus.md` (exacto, incluso declara el gap de `is_submittable`). | `is_submittable` **no** se comprueba en `set_docstatus`; solo se retiran los permisos (`core/ferris-api/src/authz/install.rs:67`), y `System Manager` los salta. Ver H5. |
| **A13** | Custom Field, Property Setter, Customize Form, Custom DocPerm, custom actions/links | **Parcial** — API/UI real, pero el DocType `Custom Field`/`Property Setter` es otra tabla y no tiene efecto | Store de customización: `core/ferris-schema/src/customization/mod.rs:28-29` (`tab_custom_field`, `tab_property_setter`), merge en `registry/stored.rs:208-225`. `Custom DocPerm`: `core/ferris-schema/src/custom_docperm.rs`, DocType en `doctypes/customization.rs:120-175`. | `GET`/`POST`/`DELETE /api/customization/{doctype}` (`/fields`, `/properties`, `/export`) (`routes.rs:319-342`); matriz `GET` / `PUT /api/doctype/permissions/{doctype}/manage` (`routes.rs:187-191`); DocPerm `GET`/`POST`/`DELETE /api/authz/role-permissions` (`routes.rs:347-354`). | No hay escritura de customización en WIT (`data` no expone custom field/property setter); `doctype-json` solo lee la metadata efectiva. | Editor de layout: `components/form/LayoutEditor.tsx:1-70`, `LayoutSettings.tsx:232`, `LayoutCustomFields.tsx`; permisos: `components/settings/RolePermissions.tsx`, `CustomPermissions.tsx`. **El DocType `Custom Field` del workspace también es editable y no surte efecto** (H1). | `core/ferris-api/src/customization/tests.rs:89-364`; `core/ferris-api/src/doctype_admin.rs:405` (add field); `core/ferris-schema/src/customization/tests`. | `docs/conceptos/actions-links-customize.md` es exacto sobre `/api/customization`, pero en `:100` confirma `tab_custom_field`, lo que evidencia la divergencia con el DocType homónimo. | El DocType `Customize Form` (`doctypes/customization.rs:11-23`) está declarado y **nadie lo lee** (grep: solo declaración, tests y workspace). |
| **A14** | DocType Action / DocType Link / conexiones | **Implementado** | Lectura de `tabDocTypeAction`/`tabDocTypeLink`: `core/ferris-schema/src/registry/stored.rs:118-160`; resolución de conexiones (externas e internas): `core/ferris-api/src/doc_meta.rs:125-170`. | `GET /api/doctype/actions/{doctype}` (`routes.rs:178`), `GET /api/doctype/connections/{doctype}/{name}` (`routes.rs:183-186`); los DocTypes se crean por `/api/resource/DocType Action` y `/api/resource/DocType Link`. | `doctype-json` incluye `actions` y `links` (`DynMeta`, `dyn_meta.rs:206-215`). | `components/form/FormSidebarExtras.tsx:45-120` (Server Action → `POST /api/method/...`, Route → `<a>`) y `:141-180` (Connections); `FormSidebar.tsx:165`. | `core/ferris-api/src/doc_meta.rs:400-430` (acciones/links/tipos); `fw/ferris-desk-web/src/lib/form-doctype.test.ts:21-42`. | `docs/conceptos/actions-links-customize.md:10-58`, `docs/api/metadatos.md:62-93`. | `get_data()` de Frappe no tiene equivalente: los enlaces internos se declaran con `table_fieldname` (`stored.rs:47-55`). Sin test E2E de ejecución de un Server Action. |
| **A15** | Propiedades de campo (unique, in_list_view, in_standard_filter, search_index, allow_on_submit, no_copy, read_only, hidden, set_only_once, …) | **Parcial** — 7 de 9 con efecto (`unique`/`search_index`/`allow_on_submit` en servidor; `read_only`/`hidden`/`in_list_view`/`in_standard_filter` solo en Desk); `no_copy` sin lector; `set_only_once` inexistente | Ver §A15. `unique`: `doctype_columns.rs:291`; `allow_on_submit`: `engine/write/update.rs:283-331`; `search_index`: `doctype_columns.rs:347-372`; `hidden`: `core/ferris-web-shared/src/meta/columns.rs:213-215` (`form_fields`); `read_only` (Desk): `fw/ferris-desk-core/src/form/layout.rs:304`; `in_standard_filter`: `fw/.../lib/list-meta.ts:381`. | Viajan en `GET /api/doctype/meta`. | Viajan en `doctype-json`; `field-config` del descriptor solo cubre un subconjunto (`ferris.wit:1044-1063`). | `in_list_view`: `lib/list-meta.ts:317-337` (`listColumns`); `in_standard_filter`: `components/list/QuickFilters.tsx`; `unique`/`in_list_view` editables en `LayoutInspector.tsx`. `no_copy` **no** se usa. | `core/ferris-schema/src/migration/tests.rs:126-135` (unique), `doctype_columns/tests.rs:322-345`; `engine/tests/permissions.rs:450-537`; `form/layout/tests.rs:551` (hidden); **sin test** del índice `search_index` ni de `no_copy`. | `docs/conceptos/campos-y-fieldtypes.md:30-32,56` afirma efecto de `no_copy` y `non_negative`; falso. | `set_only_once` no existe (`grep -rn set_only_once` → 0). `read_only_on_load`, `hide_border` y `non_negative`: declaradas, sin consumidor. |

### A5 — recorrido de los 38 fieldtypes documentados

Todos los 38 nombres de la página están en `FIELDTYPES` (`core/ferris-schema/src/fieldtype.rs:42-90`) y el test `every_documented_frappe_fieldtype_is_known` (`:242-252`) lo fija. **Ninguno falta en el esquema.** Render en el Desk (`fw/ferris-desk-web/src/components/form/FormField.tsx:288-405`):

| # | Fieldtype (Frappe) | Schema | Render Desk | Nota |
|---:|---|---|---|---|
| 1 | Data | ✓ | `DataControl` (`fields/text.tsx`) | — |
| 2 | Link | ✓ | `LinkControl` (`fields/link.tsx`) | No comprueba existencia en servidor (H7). |
| 3 | Dynamic Link | ✓ | `LinkControl` (destino desde otro campo) | — |
| 4 | Check | ✓ | `CheckControl` (`fields/choice.tsx`) | Fila inline, como Frappe. |
| 5 | Select | ✓ | `SelectControl` | — |
| 6 | Table | ✓ | `ChildTable.tsx` | Tabla hija real. |
| 7 | Attach | ✓ | `AttachControl` (`fields/attach.tsx`) | — |
| 8 | Attachment Gallery | ✓ | `AttachmentGalleryControl` | — |
| 9 | Attach Image | ✓ | `AttachControl` con `accept="image/*"` y preview | — |
| 10 | Text Editor | ✓ | `RichTextControl` (`fields/rich.tsx`) | — |
| 11 | Date | ✓ | `DateControl` (`fields/date.tsx`) | — |
| 12 | Date and Time (wire `Datetime`) | ✓ | `DatetimeControl` | — |
| 13 | Barcode | ✓ | `BarcodeControl` (JsBarcode vendorizado) | — |
| 14 | Button | ✓ | `ButtonControl` (llama a `options`) | — |
| 15 | Code | ✓ | `CodeControl` (`fields/text.tsx`) | — |
| 16 | Color | ✓ | `ColorControl` | — |
| 17 | Column Break | ✓ | layout (`FormBody`/`LayoutCanvas`), sin control | — |
| 18 | Currency | ✓ | `CurrencyControl` | — |
| 19 | Float | ✓ | `NumberControl` | — |
| 20 | Geolocation | ✓ | `GeolocationControl` (Leaflet + draw) | GeoJSON o `lat,lon`. |
| 21 | HTML | ✓ | `HtmlBlockControl` | Renderiza `options`. |
| 22 | Image | ✓ | `AttachControl` | **Divergencia:** Frappe muestra el fichero de *otro* campo; aquí es un input de subida propio (`attach.tsx:35`). |
| 23 | Int | ✓ | `NumberControl` | — |
| 24 | Small Text | ✓ | `TextAreaControl` | — |
| 25 | Long Text | ✓ | `TextAreaControl` | — |
| 26 | Text | ✓ | `TextAreaControl` | — |
| 27 | Markdown Editor | ✓ | `MarkdownControl` | — |
| 28 | Password | ✓ | `PasswordControl` | Hash + máscara en servidor. |
| 29 | Percent | ✓ | `PercentControl` | — |
| 30 | Rating | ✓ | `RatingControl` | — |
| 31 | Read Only | ✓ | `ReadOnlyControl` | — |
| 32 | Section Break | ✓ | layout | Sin colapso (H8). |
| 33 | Tab Break | ✓ | layout | — |
| 34 | Signature | ✓ | `SignatureControl` (canvas → data URL) | — |
| 35 | Table MultiSelect | ✓ | `MultiLinkControl` | **Divergencia:** se guarda como array JSON de **nombres** en `VARCHAR(255)`, no como tabla hija de objetos (`doctype_columns.rs:86-91`; `form-values.ts:252-270`). |
| 36 | Time | ✓ | `TimeControl` | — |
| 37 | Duration | ✓ | `NumberControl` | Segundos enteros; no hay input `HH:MM:SS` pese a `campos-y-fieldtypes.md:96-97`. |
| 38 | JSON | ✓ | `JsonControl` | Columna `TEXT`, validado. |

**Faltan render:** ninguno. **Extras Ferris** (no de Frappe, todos con render): `File`, `HTML Editor`, `Heading`, `Widget`, `Secret`, `Week`, `Phone`, `Email`, `URL`.

### A6 — los 9 métodos y la Document Naming Rule

| # | Método Frappe | `NamingType` | Implementación | Prueba |
|---:|---|---|---|---|
| 1 | Set by user | `Prompt` (`naming.rs:52`) | `engine/write/naming.rs:67-69` → `NameRequired` | `engine/tests/naming.rs:41-68` |
| 2 | Autoincrement | `AutoIncrement` (`:48`) | `naming.rs:46-51` (contador `autoincrement:<DocType>`) | `engine/tests/naming.rs:3-20` |
| 3 | By fieldname | `Field` (`:50`) | `naming.rs:52-66` | `engine/tests/naming.rs:73-112` |
| 4 | By Naming Series field | `NamingSeries` (`:42`) | `naming.rs:70-83` (patrón del documento) | `engine/tests/naming.rs:116-159` |
| 5 | Expression | `Expression` (`:56`) | `naming.rs:84-89` + `naming/pattern.rs:214-246` | `engine/tests/naming.rs:163-177`; `naming/tests.rs:24-32` |
| 6 | Expression (Old Style) | `ExpressionOldStyle` (`:59`) | `naming.rs:90-97` + `pattern.rs:250-257` | Solo formateador: `naming/tests.rs:36-59` (sin test de engine) |
| 7 | Random | `Random` (`:62`) | `naming.rs:98` + `pattern.rs:265-285` | Solo formateador: `naming/tests.rs:61-73` |
| 8 | UUID | `Uuid` (`:45`) | `naming.rs:45` | `engine/tests/naming.rs:24-37` (implícito) |
| 9 | By script | `Script` (`:66`) | `naming.rs:99-114`; registro `pattern.rs:100-131` (proveedor Rust, no Python) | `engine/tests/naming.rs:181-211` |

Además, `Series` (`naming.rs:38`, propio de Ferris) se prueba en `engine/tests/crud.rs:4-16` (`TODO-00001`).

**Document Naming Rule:** tabla `tabDocumentNamingRule` + hija `tabDocumentNamingRuleCondition`; selección por `disabled`, `document_type`, `priority` descendente y nombre como desempate (`engine/write/naming.rs:169-233`); condiciones AND y forma antigua `apply_if` (`:275-341`); contador persistido en la misma transacción (`:404-431`). Prueba: `engine/tests/naming.rs:216-286`. El DocType está registrado (`core/ferris-api/src/doctypes/data.rs:14-67`) y es la superficie de edición.

---

## Hallazgos críticos (ordenados por severidad)

### H1 — CRÍTICO: dos fuentes de verdad para `Custom Field`/`Property Setter`; la ruta del DocType es un no-op silencioso

- El motor lee **`tab_custom_field`** y **`tab_property_setter`** (`core/ferris-schema/src/customization/mod.rs:28-29`, DDL en `:171-202`, merge en `core/ferris-schema/src/registry/stored.rs:208-225`).
- El DocType `Custom Field` se materializa en **`tabCustomField`** (`core/ferris-schema/src/doctypes/customization.rs:27-52` + `document_table` elimina espacios, `migration/schema.rs:14-23`). Son tablas distintas.
- Escribir el DocType por la vía genérica solo invalida la caché y **no** escribe la tabla que el motor lee: `core/ferris-api/src/store/crud.rs:14-35` (`META_DOCTYPES` → `invalidate_all_meta`, ningún puente a `CustomizationStore`).
- El propio código reconoce las dos formas de almacenamiento y las separa: `core/ferris-api/src/doctype_admin/delete.rs:65-86` limpia `tab_custom_field`/`tab_property_setter` («the rows `effective_meta` merges») **y** `tabCustomField`/`tabPropertySetter` («the DocType tables the Desk can browse»). Las columnas ni siquiera coinciden (`doctype`/`fieldname` frente a `dt`/`doc_type`).
- El workspace Build enlaza esos DocTypes como superficie de usuario (`core/ferris-schema/src/workspaces.rs:41-42`; `core/ferris-api/src/workspaces.rs:168-193`), así que un usuario puede crear un "Custom Field" y no ver ningún efecto. Contradice `AGENTS.md` «DocType-first settings… no second editor or second storage key» y el propio `doctype_first` del repo.
- El editor correcto (layout) sí usa `/api/customization` (`fw/ferris-desk-web/src/components/form/LayoutEditor.tsx:66`).

### H2 — ALTO: las reglas condicionales no se aplican en el servidor y el código afirma lo contrario

- `depends_on`, `mandatory_depends_on` y `read_only_depends_on` solo se evalúan en `fw/ferris-desk-core/src/rules.rs:100-151`, invocado por la SPA (`use-form-actions.ts:243-248`). El motor valida únicamente `reqd` (`core/ferris-document/src/validation/mod.rs:20`) y los límites de tipo.
- Los comentarios de `rules.rs:109-112` y `:124-126` dicen literalmente «the server enforces the same rule» / «the server's validation is the authority»; es **falso** en este árbol: `grep -rn "mandatory_depends_on\|read_only_depends_on" core/ferris-document` no devuelve ninguna lectura.
- Consecuencia: un cliente que llama `POST /api/resource/{doctype}` (o un plugin WASM con `docstore-write`) guarda un documento que el formulario habría bloqueado. No hay defensa en profundidad.
- La página `docs/conceptos/campos-y-fieldtypes.md:39-43` sí lo reconoce («`depends_on` no es una regla de servidor»), pero el código se contradice a sí mismo y la matriz de paridad no lo advierte.

### H3 — ALTO: `no_copy` y `non_negative` no tienen lector, `set_only_once` no existe; los docs prometen efecto

- `no_copy` solo se declara y se transporta (`core/ferris-schema/src/registry/types.rs:200`, `customization/properties.rs:94`, `contract/meta/field.rs:111`). El duplicado copia todo: `duplicate_payload` no filtra por `no_copy` (`fw/ferris-desk-core/src/form/payload.rs:179-190`). Cero lectores en Desk/Core/API.
- `non_negative` solo se parsea (`properties.rs:84`); ningún validador lo consulta (`validation/mod.rs:38-61`). Un `Currency` negativo pasa.
- `set_only_once` **no existe**: `grep -rn set_only_once` sobre `FerrisCore` y `FerrisFramework` devuelve 0 líneas. No está en `FieldMeta` ni en `DynField`.
- `docs/conceptos/campos-y-fieldtypes.md:32` («`no_copy` | Se excluye al duplicar») y `:56` («`non_negative` | Restricciones numéricas») son falsos.
- Bonus: `read_only_on_load` se declara y se emite al descriptor (`fw/ferris-wasm/src/descriptor/doctype.rs:114,339`) pero no se proyecta a `FieldState`; `hide_border` no tiene lector en la SPA.

### H4 — ALTO: el Virtual DocType no es usable por una app y su `total`/`count` es incorrecto

- El trait y el registro son públicos en Rust (`core/ferris-document/src/engine/support/virtual_fields.rs:62-105`) pero **no hay ninguna función en `ferris.wit`** para registrar un provider (`grep -n virtual fw/ferris-wasm/wit/ferris.wit` → solo `:501` en un comentario). Un plugin WASM no puede crear un Virtual DocType funcional; tampoco lo hace ningún vertical del repo (`grep -rn register_virtual_doctype` → definición y re-exports, ningún llamador).
- `DocumentEngine::list` devuelve `total = documents.len()` (`core/ferris-document/src/engine/read.rs:423`) y el host fija `limit = query.limit.or(Some(DEFAULT_LIMIT))` (`fw/ferris-wasm/src/host_impl/query.rs:172-174`). Un provider que pagina (como exige su contrato) hace que la lista solo conozca una página y que `count-docs` devuelva como máximo el límite. `count_docs` reutiliza `query_documents` con `fetch_rows=false` (`host_impl/docstore.rs:186-189`).
- **No hay ninguna prueba** de `register_virtual_doctype` ni del ciclo CRUD/list de un virtual (`engine/tests/fields.rs:54` cubre solo Virtual DocField).
- `docs/referencia/paridad-frappe.md:28` lo marca **Implementado**; `docs/conceptos/doctypes-virtuales.md` es honesto, pero la matriz de producto no.

### H5 — MEDIO: `is_submittable` no se exige al enviar

- `set_docstatus` no lee el flag (`core/ferris-document/src/engine/write/docstatus.rs:20-120`); el flag solo elimina `Submit`/`Cancel` al traducir permisos (`core/ferris-api/src/authz/install.rs:67` → `core/ferris-core/src/permissions/policy.rs:266`). `System Manager` los salta, así que puede enviar un DocType no submittable (0→1) y el motor lo acepta.
- `docs/conceptos/docstatus.md:51-56` lo declara abiertamente; es una divergencia funcional con Frappe (que lanza error) y un hueco de integridad.

### H6 — MEDIO: la metadata de DocType vive en un blob `meta_json`, contra la regla columnar

- `core/ferris-document/src/doctypes/store.rs:18-20`: «The full metadata travels in the `meta_json` field… the columns are a projection, `meta_json` is the source»; escritura en `:120-127`.
- `AGENTS.md` §2 y `docs/arquitectura/modelo-de-datos.md:6-8` afirman «no hay blob JSON por documento». La excepción es deliberada (índices, workflow, cola de flags), pero no está documentada como excepción y rompe la uniformidad que la propia página vende.

### H7 — MEDIO: contradicciones documentales verificables

| Afirmación | Dónde | Realidad |
|---|---|---|
| «el motor guarda el documento como JSON» | `docs/referencia/fieldtypes.md:11` | Falso: columnas reales (`core/ferris-schema/src/doctype_columns.rs:1-10`; `docs/arquitectura/modelo-de-datos.md:6-8`). |
| «`Link` … el motor comprueba que no esté vacío» | `docs/referencia/fieldtypes.md:35` | `validate_link` es un no-op explícito que **permite** vacío (`core/ferris-document/src/validation/rules.rs:3-16`); no hay comprobación de existencia en ningún sitio (`grep -rn "link_exists\|LinkExists"` → 0). |
| «`Table MultiSelect` … array de objetos» | `docs/conceptos/campos-y-fieldtypes.md:113-114` | Guarda un array JSON de **nombres** en `VARCHAR(255)` (`doctype_columns.rs:86-91`; `fw/.../lib/form-values.ts:252-270`). |
| «No hay endpoint de borrado» | `docs/api/doctype-builder.md:53` | `DELETE /api/doctype/{name}?force=true` existe (`routes.rs:168-171`; `router/doctype_admin.rs:56-81`). |
| `naming_type` = `series, uuid, auto, field, prompt` | `docs/api/metadatos.md:29` | El enum serializa `snake_case` (`naming.rs:30`): `auto_increment`, `naming_series`, `expression`, `expression_old_style`, `random`, `script`. `auto` no existe. |
| «`Duration` … el `HH:MM:SS` lo compone el Desk» | `docs/conceptos/campos-y-fieldtypes.md:96-97` | El Desk usa `NumberControl` (segundos), sin composición `HH:MM:SS` (`NUMERIC_TYPES`, `fw/.../lib/form-values.ts:21-27`). |

### H8 — MEDIO: `collapsible` / `collapsible_depends_on` no tienen render

- Hay evaluador (`fw/ferris-desk-core/src/rules.rs:145-151`) y test (`:588-598`, corpus `:85-97`), pero **ningún componente** consume `is_collapsed` (`grep -rn is_collapsed` solo aparece en `rules.rs` y tests) y `LayoutCanvas` no tiene estado de sección colapsada. `docs/conceptos/campos-y-fieldtypes.md:59` lo lista como «agrupación visual».
- La propia función admite que «es la única regla cuya semántica nunca se implementó» (`rules.rs:141-143`).

### H9 — BAJO: divergencias de render/semántica en A5

- `Image` se comporta como `Attach Image` (subida propia) en vez de mostrar el fichero de otro campo (`fw/ferris-desk-web/src/components/form/fields/attach.tsx:35`), aunque el auditor estático exige que `options` apunte a un campo (`fw/ferris-server/tests/host_doctype_audit.rs:239-247`). Metadata y UI no coinciden.
- `Duration` se pinta como número de segundos, sin `HH:MM:SS`, pese a `docs/conceptos/campos-y-fieldtypes.md:96-97`.
- `Week` no tiene validación de formato (cae en `_ => {}`, `validation/mod.rs:60`); los docs lo admiten (`campos-y-fieldtypes.md:104-105`).

### H10 — BAJO: huecos de superficie y de prueba

- El builder de DocTypes no expone `naming_type`/`naming_field` (solo `naming_series` vía property setter, `fw/.../LayoutSettings.tsx:72`); un DocType `custom` no puede elegir "Autoincrement"/"UUID"/"Expression" desde la UI, solo por API/Rust/WASM.
- No hay test del índice que genera `search_index` (`core/ferris-schema/src/doctype_columns.rs:347-372`; `grep search_index` en `doctype_columns/tests.rs` → 0).
- No hay test de las rutas REST de submit/cancel/amend ni del WIT `set-docstatus`.
- `Customize Form` es un DocType inerte (`core/ferris-schema/src/doctypes/customization.rs:11-23`; sin lector).

---

## No verificado

1. **No se ejecutó ninguna compilación ni test** (no se permite modificar el repo; la regla de contenedor exige `docker compose run`). Todos los «Pruebas» son lecturas del fuente: si un test está roto o no compila, este informe no lo detecta.
2. **No se ejecutó DDL** en PostgreSQL/MySQL/SQLite; los tipos de columna y los índices se citan del generador, no de una base real.
3. **No se probó el ciclo virtual end-to-end** (no existe provider en el árbol). La afirmación sobre `total`/`count` se deriva de leer `read.rs:423` + `host_impl/query.rs:172-174`; no se ejecutó.
4. **No se auditó la semántica exacta de Frappe en servidor** para `mandatory_depends_on` (no hay copia de Frappe en el workspace). H2 se sostiene sin eso: el propio comentario del código afirma enforcement de servidor y el código no lo tiene, y un cliente REST puede saltarse la regla.
5. No se revisaron las páginas `0.2/*` de FerrisDocs (versión histórica); los hallazgos de docs se refieren solo a la versión actual.
6. No se auditó la proyección `DynMeta` propiedad por propiedad más allá de las que exige A1–A15; puede haber más propiedades declaradas sin lector.
7. No se comprobó si `ferris migrate` reaplica `customizations/*.json` (fuera del alcance A).
