# Auditoría F — Consistencia de FerrisDocs contra el código

Alcance: features A–F del checklist, con foco en `referencia/paridad-frappe.md`,
`arquitectura/*`, `conceptos/*`, `guias/scripts.md`, `guias/sitio-publico.md`,
`guias/email.md`, `guias/informes-e-impresion.md`, `frontend/*`,
`configuracion/*` y `referencia/doctypes-incluidos.md`, más `api/*` y
`referencia/fieldtypes.md` por su impacto en F1/F5.

Método: lectura de la página, localización de la afirmación, lectura del
símbolo/implementación citada y contraste con `Cargo.toml`, rutas montadas y
tests. No se ha modificado ningún repositorio. Símbolos citados con
`archivo:línea`; los de FerrisCore se prefijan con `FerrisCore/`.

> Nota de alcance: la revisión es una **muestra dirigida** (features A–F y las
> páginas pedidas), no un diff frase a frase de las ~140 páginas. Los recuentos
> de abajo cuentan solo afirmaciones efectivamente examinadas.

## Resumen

| Métrica | Nº |
|---|---:|
| Afirmaciones verificables examinadas | 145 |
| Correctas | 115 |
| Inexactas | 16 |
| Falsas | 6 |
| No verificables | 8 |

Las 22 discrepancias están en la tabla siguiente (algunas páginas repiten la
misma afirmación y se agrupan en una fila).

Los aciertos más relevantes que **no** deben tocarse: el modelo columnar
(`arquitectura/modelo-de-datos.md`), los 47 fieldtypes y su allowlist
(`ferris-schema/src/fieldtype.rs:42-90`), los 19 `HookPoint`
(`FerrisCore/ferris-core/src/hooks/point.rs:73-103`), el orden de hooks de
insert/update/submit (`ferris-document/src/engine/write/*.rs`), el sandbox Rhai
y sus límites (`ferris-script/src/engine.rs:30-75`), la matriz de features de
Cargo (`ferris-server/Cargo.toml`), las rutas de email con sus topes
(`ferris-server/src/router/email.rs:54-63`), el motor de impresión
(`ferris-print/src/engine/config.rs:42-51`) y las tres rutas de print
(`ferris-print/src/http/mod.rs:150-160`).

## Tabla de discrepancias

| Página | Afirmación | Código | Veredicto | Corrección propuesta |
|---|---|---|---|---|
| `referencia/fieldtypes.md:10-11` | «Un `fieldtype` no es una columna SQL: el motor guarda el documento como JSON y valida/renderiza según el tipo». | El documento se reconstruye de columnas reales: `FerrisCore/ferris-schema/src/migration/schema.rs:32` (`document_columns`), `FerrisCore/ferris-schema/src/doctype_columns.rs`, y la propia doc lo dice en `arquitectura/modelo-de-datos.md:6-8`, `conceptos/doctypes.md:158-161`, `configuracion/base-de-datos.md:21`. | **Falso** | El `fieldtype` sí determina la columna SQL (o su ausencia: `NON_STORED_FIELDTYPES`, `fieldtype.rs:102-112`) además de la validación y el control. Reescribir el párrafo. |
| `referencia/fieldtypes.md:6` | «Siete tipos llevan lógica propia en Ferris». | El dispatch aplica regla propia a ~20 tipos: `FerrisCore/ferris-document/src/validation/mod.rs:38-69` (Link, Select, Email, Phone, URL, Currency/Float, Int, Percent, Rating, Duration, Geolocation, Signature, Attach, Date/Datetime/Time, Check, JSON, más Password/Secret). | **Inexacto** | Quitar el número o enumerar los tipos con regla. |
| `api/recursos.md:57-58` | «Un documento enviado (`docstatus = 1`) es `409` (`Submitted`): no se edita ni se borra». | Editar un enviado devuelve `ValidationError::Invalid` → **400**: `FerrisCore/ferris-document/src/engine/support/fields.rs:210-222`. Borrar devuelve la misma validación: `FerrisCore/ferris-document/src/engine/write/delete.rs:146-149`. `error_response` no tiene rama para `Submitted`/`Cancelled`: `FerrisCore/ferris-api/src/router/error.rs:12-54`; `DocumentError::Submitted` (`FerrisCore/ferris-core/src/error.rs:197-200`) no se construye en ningún sitio del workspace. | **Falso** | Documentar `400` con el mensaje real, o mover el mapeo a `409` en código (fuera del alcance de esta auditoría). No prometer `409`. |
| `api/errores-y-permisos.md:145-151` | Ejemplo `{"error":"conflict","message":"document is submitted, cannot modify"}` y «Un `409` por documento enviado es un permiso: es el ciclo de vida». | El texto existe solo como `Display` de la variante muerta `DocumentError::Submitted` (`FerrisCore/ferris-core/src/error.rs:197-200`), que **nunca se construye** (`grep -rn "DocumentError::Submitted"` en ambos repos → 0 resultados). La ruta real de edición/borrado devuelve 400 con `` `x` cannot be changed on a submitted document (allow_on_submit = false) `` (`fields.rs:218-221`) o `"Submitted Record cannot be deleted…"` (`delete.rs:146-149`). | **Falso** | Sustituir el ejemplo por `400`/`bad_request` y el mensaje real; borrar la frase del `409`. |
| `guias/informes-e-impresion.md:138-140` | «No hay ruta de informe preparado: el motor no encola un `Prepared Report`, así que la ruta no se monta en lugar de fingir un job». | Sí hay ruta, de solo lectura: `GET /api/report/prepared` en `FerrisFramework/ferris-server/src/router/build.rs:532-536` y `ferris-server/src/router/system.rs:51-64`. El store existe: `tab_prepared_report` y `ReportEngine::prepare/list_prepared/get_prepared` en `FerrisFramework/ferris-report/src/query/prepare.rs:14,42,78,105`. Lo que no hay es **ruta de encolado**. | **Falso** | Decir: «existe `GET /api/report/prepared` (lista el store); no hay ruta que encole un preparado». Enlazar `operaciones/observabilidad.md:83-84`, que ya lo documenta bien. |
| `arquitectura/modulos-nativos.md:197-198` | «`jobs` y `scheduler` no encajan en `routes()`: necesitan `boot`/`shutdown`, que el trait no expone». | El trait **sí** expone `boot` y `shutdown`: `FerrisCore/ferris-api/src/module.rs:192-205`, y la propia página los lista en su snippet de contrato (líneas 49-50). | **Falso** | El motivo real es que no aportan rutas HTTP; `boot`/`shutdown` existen desde el contrato. Reescribir la frase. |
| `arquitectura/crates.md:143` | «`features.search = true` en la config de un build sin `search` no enciende nada». | No existe feature de Cargo `search` (`ferris-server/Cargo.toml` líneas de `[features]`; `ferris-cli/Cargo.toml`). Sí existe el flag runtime `FeatureFlags.search` (`FerrisCore/ferris-core/src/config/models/features.rs:48`) y **sí** enciende la ruta: `FerrisCore/ferris-api/src/router/routes.rs:374-376`. La propia doc lo aclara en `configuracion/features.md:104-107`. | **Falso** | Quitar `search` del ejemplo de features de Cargo; usar `print` o `realtime` y remitir a `features.md`. |
| `arquitectura/index.md:132` | «Las decisiones que sostienen este mapa (**blob único**, extracción del Desk, SolidJS 2…)». | ADR 0001 se titula «Columnas, no blob» y prohíbe el blob: `arquitectura/decisiones.md:11-17`; `modelo-de-datos.md:6-8`. | **Inexacto** | «columnas, no blob». |
| `referencia/host-features.md:14-28,113` | La tabla enumera solo features de Cargo y luego afirma «Una feature apagada elimina la ruta: `/api/search` sin `search`…», presentando `search` como feature de Cargo. | `search` y `webhooks` son flags de runtime, no features de Cargo: `FerrisCore/ferris-core/src/config/models/features.rs:48,50`; `configuracion/features.md:104-107`. | **Inexacto** | Separar «features de Cargo» y «flags `[features]` sin feature» en dos tablas, e incluir `search`/`webhooks` en la segunda. |
| `api/metadatos.md:29` | `naming_type` vale `series`, `uuid`, `auto`, `field`, `prompt`. | Enum real serializado en snake_case: `series`, `naming_series`, `uuid`, `auto_increment`, `field`, `prompt`, `expression`, `expression_old_style`, `random`, `script` (`FerrisCore/ferris-schema/src/contract/meta/naming.rs:31-67`; `dyn_meta.rs:31`). `auto` no existe. | **Inexacto** | Corregir a `auto_increment` y listar los diez valores. |
| `conceptos/actions-links-customize.md:116-137` | Lista cerrada de propiedades que `apply` reconoce (10 de campo, 6 de DocType) y aviso de que una propiedad fuera de la lista «no tiene efecto». | El código aplica muchas más: `FerrisCore/ferris-schema/src/customization/properties.rs:55-138` (precision, max_length, min/max_value, non_negative, width, print_width, length, `fetch_from`, `fetch_if_empty`, bold, allow_on_submit, search_index, sort_options, in_global_search, in_preview, in_filter, print_hide, report_hide, ignore_* , convert_to_user_timezone, collapsible*, mandatory_depends_on, read_only_depends_on, columns, permlevel, mask…) y `apply_doctype_property` (:140+) añade `date_field`, `default_view`, `kanban_group_field`, `kanban_card_fields`, etc. | **Inexacto** | Decir que la lista es un subconjunto, o generar la lista desde las dos funciones; el aviso actual hace creer que propiedades reales no funcionan. |
| `referencia/doctypes-incluidos.md:38` | «`Workspace` + `Workspace Link`, `Shortcut`, `Chart`, `Number Card`, `Quick List`, `Custom Block`». | Los DocType registrados son `Workspace Shortcut`, `Workspace Chart`, `Workspace Number Card`, `Workspace Quick List`, `Workspace Custom Block`: `FerrisCore/ferris-schema/src/doctypes/workspace.rs:216,273,290,307,335`. | **Inexacto** | Usar los nombres completos; los cortos son etiquetas de campo. |
| `frontend/desk.md:78-79` | `GET /api/workspace/{name}` devuelve «las seis tablas (`shortcuts`, `links`, `charts`, `number cards`, `quick lists`, `custom`)». | Devuelve un objeto `blocks` con claves snake_case: `number_cards`, `quick_lists`, `custom_blocks` (`FerrisCore/ferris-schema/src/contract/desk.rs:126-145`; proyección en `ferris-api/src/desk/modules.rs:149-161`). El `PUT` sí acepta tablas planas porque `normalize_page_body` las mueve a `blocks` (`ferris-api/src/workspace_pages.rs:237-250`). | **Inexacto** | Distinguir lectura (`blocks.*`) de escritura (plana aceptada); corregir los nombres. |
| `frontend/dashboards-y-widgets.md:126-127` | `GET /api/workspace/{name}` devuelve «las tablas `shortcuts`, `links`, `charts`, `number cards`, `quick lists` y `custom`». | Igual que la fila anterior: `blocks.{links,shortcuts,charts,number_cards,quick_lists,custom_blocks}`. | **Inexacto** | Misma corrección. |
| `configuracion/servidor.md:53` | El rol `web` sirve «`/static/*`, `/pkg/*` y el bundle estático». | No hay ruta `/static`: `ferris-server/src/router/desk.rs:80-99` solo marca cacheables `/assets/` y `/pkg/`; `/static` aparece únicamente como prefijo reservado y como ruta silenciosa de observabilidad (`observability/mod.rs:281`). | **Inexacto** | Quitar `/static/*`; el bundle es `index.html` + `assets/` + `pkg/`. |
| `guias/archivos.md:138` | «subida reanudable: **no implementada** (no hay tus; el directorio `tus_uploads/` no existe)». | El directorio existe con `.part` huérfanos: `FerrisFramework/ferris-files/tus_uploads/` (p. ej. `0192996c-….part`). Ningún código lo escribe ya (`grep -rn tus_uploads ferris-files/src` → 0). | **Inexacto** | Quitar la referencia al directorio (o decir «quedan restos de un tus retirado»); la conclusión «no implementada» es correcta. |
| `api/index.md:64-68` | «Tres credenciales aceptadas» y lista dos viñetas idénticas `Authorization: token <key>:<secret>`. | El middleware acepta cookie de sesión, API key (`Authorization: token`) y certificado de cliente en `/api/method` (`arquitectura/peticion-http.md:50-52`; `ferris-auth`). La lista está duplicada y no menciona el certificado. | **Inexacto** | Corregir a tres credenciales distintas (cookie, API key, certificado de cliente solo en `/api/method`). |
| `referencia/errores.md:100` | `Submitted` / `Cancelled` como variantes de `DocumentError` «cuando el estado no permite la operación». | Las variantes existen (`FerrisCore/ferris-core/src/error.rs:197-200`) pero **no se construyen** en ningún punto del workspace; el motor usa `ValidationError::Invalid`. | **Inexacto** | Marcarlas como reservadas/no emitidas, o retirarlas de la tabla hasta que se usen. |
| `referencia/paridad-frappe.md:28` | «DocTypes virtuales y Virtual DocField — **Implementado** — Registro y motor…». | Motor y registro público existen (`FerrisCore/ferris-document/src/engine/support/virtual_fields.rs:89-105,142-194`), pero: ningún crate de producción llama a `register_virtual_doctype`/`register_virtual_field` (`grep -rn` en FerrisFramework → 0); ningún DocType declara `is_virtual` fuera del builder; una app WASM puede declarar `is_virtual` por `schema.declare-doctype` pero **no** puede registrar un proveedor (el WIT no lo expone: `ferris-wasm/wit/ferris.wit:451-519`). Además el DocType virtual no aparece en `/api/modules` ni en la búsqueda (`FerrisCore/ferris-api/src/desk/modules.rs:22`, `desk/search.rs:92`), contra el «mismo Desk» de `conceptos/doctypes-virtuales.md:10`. | **Inexacto** | Bajar a **Parcial**: «motor y API Rust de registro; sin proveedor de producto, sin DocType declarante y sin vía WIT; no se lista en módulos/búsqueda». |
| `referencia/paridad-frappe.md:105` | «Usuarios, roles, **Role Profile**, invitaciones, MFA — Implementado». | `Role Profile` existe como DocType y como `User.role_profile` (`FerrisCore/ferris-auth/src/doctypes/role_profile.rs:10`, `doctypes/user.rs:46`), pero ningún código expande un perfil en roles: `grep -rn role_profile ferris-auth/src ferris-api/src` fuera de los DocTypes → 0 resultados. Los roles efectivos salen de `User.roles`/`Has Role`. | **Inexacto** | O quitar `Role Profile` de la fila, o implementar la expansión; hoy es un DocType sin cableado. |
| `referencia/paridad-frappe.md:37` | «Realtime, jobs y scheduler — **Implementado**», con la definición de Implementado como «datos, API, UI y permisos» (línea 15). | El motor emite eventos y hay SSE/socket.io (`guias/realtime.md`), pero el Desk no tiene cliente socket.io y no refresca por eventos: la propia guía lo dice en `guias/realtime.md:6-10`. No hay UI de realtime en el producto. | **Inexacto** | Separar: jobs/scheduler Implementado; realtime **Parcial** (backend completo, sin consumo en el Desk). |

## Omisiones (features del código no documentadas)

1. **Informes preparados.** `tab_prepared_report`, `ReportEngine::prepare`,
   `list_prepared` y `get_prepared` (`ferris-report/src/query/prepare.rs`) y
   `GET /api/report/prepared` (`ferris-server/src/router/system.rs:53`) no
   aparecen en `guias/informes-e-impresion.md` ni en la matriz de paridad. La
   guía, además, niega la ruta (ver tabla).
2. **Flags `[features]` sin feature de Cargo.** `search` y `webhooks` existen
   como `FeatureFlags` (`FerrisCore/ferris-core/src/config/models/features.rs:48,50`)
   y están en `configuracion/features.md:88-107`, pero faltan en la tabla de
   `referencia/host-features.md` y se confunden con features de Cargo en
   `arquitectura/crates.md:143`.
3. **Límite de virtual DocType/Field en apps.** `apps/wit.md` y
   `conceptos/doctypes-virtuales.md` no dicen que un guest WASM no puede
   registrar un `VirtualDoctypeProvider`; solo hay registro Rust
   (`virtual_fields.rs:89-105`). Un `schema.declare-doctype` con `is_virtual`
   desde una app quedaría sin proveedor y fallaría en lectura.
4. **Assets y bundling (E9/E10 de Frappe).** La matriz de paridad no tiene fila
   para assets estáticos/bundling (ni «No» ni «Parcial»). El código tiene
   `/files/*`, `/api/files`, `File` DocType y el bundle Vite, pero no un pipeline
   de bundling de assets de apps tipo Frappe. Al no estar ni implementado ni
   declarado como gap, la página incumple su propia regla de gaps declarados.
5. **SMS (E15).** `io::notify` solo admite `email`, `push`, `in-app`, `webhook`,
   `all` (`guias/realtime.md:165`); la paridad no declara la ausencia de SMS.
6. **`DocType Action`/`DocType Link`** sí están, pero el catálogo
   `referencia/doctypes-incluidos.md` no menciona el tope de 100 filas del
   enlace interno ni que `Permission Type` se publica con `role` vacío; está en
   `conceptos/actions-links-customize.md` y `doc_meta.rs:175`, duplicado solo a
   medias en el catálogo.
7. **Campos de `Web Page` omitidos.** `template`, `published_on` y `meta_image`
   existen (`ferris-website/src/doctypes.rs:70-110`) pero no están en la tabla de
   `guias/sitio-publico.md:20-29`; un lector no sabe que la fila los tiene.
8. **`Blog` en la librería.** `ferris-website/src/website/blog.rs` expone
   `Blog`/`BlogPost` (en memoria, sin DocType ni rutas). La paridad dice «No» y
   es correcto para el producto, pero el catálogo de crates/arquitectura no
   menciona que ese módulo exista como API pública sin superficie.

## Enlaces/estructura rota

- `api/index.md:64-68`: la lista de credenciales repite la misma viñeta
  (`Authorization: token …`) y anuncia «tres» cuando solo describe dos; no
  menciona el certificado de cliente.
- `referencia/errores.md:91-109`: la sección «Document» enumera bajo ese título
  variantes que son de `SecretError` (`NotRecoverable`, `UnknownKeyId`,
  `AuthenticationFailed`); el agrupado induce a error.
- No se han encontrado enlaces internos rotos en las páginas del alcance: las
  338 referencias `](/…)` resuelven a un `.md`/`.mdx` o a un `index.md`
  existente (script de comprobación sobre `src/content/docs`, excluyendo
  `0.2/`). El sidebar de `astro.config.mjs:94-260` incluye todas las páginas del
  alcance.
- `configuracion/servidor.md:53` cita una ruta que ya no existe (`/static/*`);
  no es un enlace, pero deja al operador buscando un prefijo inexistente.

## No verificado

- `referencia/paridad-frappe.md:52` «Navegación y formularios **probados** en
  móvil»: existen bottom nav, drawer y rail (`ferris-desk-web/src/app/mobile-shell.tsx`,
  `components/ui/sidebar.tsx`), pero no he ejecutado la SPA ni probado en
  dispositivo; la palabra «probados» no se puede confirmar desde el código.
- `paridad-frappe.md:68-69` (dashboards/charts con «un agregado real»): he
  verificado que existen `WidgetHost`, `CodeWidget` y los endpoints de layout,
  pero no he ejecutado un chart contra datos; no confirmo la semántica del
  agregado ni las series/group-by.
- `guias/email.md:104-110` (poll cada 60 s, backoff 10 s→15 min, idempotencia
  `(account, mailbox, imap_uid)`): verificado en configuración y código
  (`ferris-email/src/inbound/poller.rs:52-54`, `imap/client/session.rs:51,108-115`),
  pero no contra un servidor IMAP real.
- `guias/informes-e-impresion.md:360-369` (límites de plantilla y `fuel`):
  constantes confirmadas (`ferris-print/src/engine/config.rs:42-51`); no he
  ejecutado un render que agote cada límite.
- `referencia/doctypes-incluidos.md`: comprobé por `grep` la existencia de los
  DocTypes citados (incluidos `Desk Layout`, `Dashboard Layout`,
  `Dashboard Settings`, `Desired State`, `DocType Layout`, `Module Onboarding`,
  `Auto Email Report`), pero no que todos estén registrados en **cada** matriz
  de features; el catálogo depende de la feature, como la propia página avisa.
- E10 (asset bundling) y E13 (nginx/supervisor): no hay implementación ni
  página que verificar; quedan fuera de esta muestra.
- `paridad-frappe.md:47` («pin por módulo»): el prop `onPinWorkspace` existe
  (`ferris-desk-web/src/app/sidebar.tsx:63,187`), pero no he verificado el flujo
  completo de fijado/desfijado en la UI.
- Cualquier afirmación de rendimiento («tabla virtualizada», «N+1»): leída en
  código, no medida.
