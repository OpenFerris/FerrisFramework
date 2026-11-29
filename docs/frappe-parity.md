# Paridad con Frappe Framework — matriz de estado

Actualizado: 2026-11-29.

La referencia es el índice de <https://docs.frappe.io/framework/user/en/basics>
y las páginas de Desk, DocTypes, Form Tours, Workspaces, Sidebar, Report Builder,
Printing y Desktop. «Implementado» significa que hay una ruta de producto, no solo
una declaración de DocType. «Parcial» significa que el dato existe y hay UI para
una parte, pero falta el flujo completo. «No» es un gap declarado.

Las decisiones de las dos superficies nuevas están en
[ADR 0011 — Workspace pages](adr/0011-workspace-pages.md) y
[ADR 0012 — System Console](adr/0012-system-console.md).

La deuda de tamaño del Desk está en [refactor-backlog.md](refactor-backlog.md).

## Núcleo de datos

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| DocTypes, campos, tipos, child tables, Singles | Implementado | `ferris-schema`, `ferris-document`, constructor de DocTypes |
| DocTypes virtuales y Virtual DocField | Implementado | registro y engine |
| Naming series, `autoname`, `name` manual | Implementado | motor de naming |
| Metadatos, vistas por DocType, `title_field`, índices | Implementado | `/api/doctype/meta` |
| Permisos por rol, DocPerm, permlevel, shares | Implementado | `ferris-auth` + engine |
| User Permissions (narrowing por link) | Implementado | motor aplica reglas; alta/edición en el DocType `User Permission` |
| Auditoría de documentos / Version | Implementado | DocType `Version`; el historial del formulario pinta actor, fecha, tipo y diff por campo, y permite restaurar |
| Traducciones de metadatos y UI | Implementado | catálogos en/es + `/api/i18n` |
| Preferencias de usuario (tema, sidebar, móvil) | Implementado | campos del DocType `User` + `GET/PUT /api/auth/preferences`; `localStorage` solo cachea |
| REST de recursos, list, single, method | Implementado | `/api/resource`, `/api/single`, `/api/method` |
| Realtime, jobs y scheduler | Implementado | `ferris-realtime`, `ferris-jobs`, `ferris-scheduler` |
| Email transaccional, plantillas y envío | Parcial | vertical `ferris-email` (SMTP, cola, IMAP, `Email Template` cargadas al arrancar); `POST /api/email/send`, `/api/email/inbox/{name}/reply`, `/api/email/inbox/{name}/status` y `/api/email/groups/{name}/send` con CSRF, rol `System Manager` y límite por usuario; Reply en el formulario de `Inbound Email`. Falta UI de redacción/inbox, adjuntos salientes y entrantes, unsubscribe público firmado y navegación de carpetas IMAP. |
| Web Pages y Web Forms crudos | Implementado | `Web Page` y `Web Form` guardan `html`, `javascript` y `css` y se sirven como documento propio: el HTML se entrega sin sanear (código de administrador), el CSS se inyecta en `<head>`, el JS en `<body>` y **todos** los `<script>` reciben el nonce CSP de la respuesta. No hay constructor de campos ni render desde metadata; el editor es el formulario genérico del DocType. `POST` de la ruta de un `Web Form` acepta JSON o form-urlencoded y crea **un** documento en `doc_type`, rechaza columnas del motor (`owner`, `name`, `docstatus`, …) y devuelve `{ "ok": true, "name": … }`; invitados solo si `allow_guest` y el destino es `Lead`/`Contact`. `robots.txt`/`sitemap.xml` se mantienen. El JS del sitio usa `/api/resource` con la sesión. Falta subida de adjuntos y un editor visual de HTML. |

## Desk y navegación

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Desktop con apps/workspaces | Implementado | `/desk` con iconos, carpetas y arrastre |
| Dock de módulos y apps screen | No | la navegación actual usa workspaces/sidebar; falta el dock v16 |
| Sidebar por módulo, grupos y pin | Implementado | `src/app/sidebar*` |
| Sidebar personalizable (reorder/hide/reset) | Implementado | preferencia por usuario en `User.sidebar_preferences` (`GET/PUT /api/auth/preferences`); `ferris.sidebar.preferences` es solo la cache local del primer paint; la definición compartida del workspace no se modifica |
| Workspace pages con bloques (shortcuts, cards, charts, number cards, quick lists) | Implementado | `/workspace/:name` + `GET /api/workspace/{name}`: shortcuts, links agrupados por `Card Break`, charts, number cards, quick lists y custom HTML saneado. Cada bloque carga su propio documento; una configuración ausente se declara y un chart pinta **un** agregado real, nunca una serie inventada. Sin editor visual ni dock (ADR 0011). |
| Manage Workspaces, My Space, Reset to Standard | Parcial | Ajustes → Workspaces lista las páginas visibles (ocultas incluidas), enlaza al formulario genérico de `Workspace`, ofrece reset solo a las `standard` (`POST /api/workspace/{name}/reset`) y borrado solo a las que no lo son (`DELETE`). My Space personal sigue pendiente. |
| Búsqueda global, notificaciones, cuenta, tema, idioma | Implementado | paleta, panel, user menu |
| Móvil: bottom nav, drawer, rail y formularios | Implementado | E2E móvil |
| Atajos de teclado y tour guiado | Implementado | diálogo + `FormTour` |

## Vistas

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| List View: paginación, filtros, orden, columnas, selección | Implementado | tabla virtualizada |
| Form View: tabs, secciones, columnas, links, adjuntos, comentarios, PDF | Implementado | form actual + Print Center |
| Form View: tours guiados | Implementado | `FormTour` + endpoint existente |
| Kanban, Calendar, Tree, Gantt | Implementado | vistas de colección |
| Report View básico con filtros, totales, CSV y print | Implementado | `/desk/:module/:doctype/report` |
| Report Builder (List Report guardable) | Implementado | definición versionada en `Report.query`; columnas, filtros, orden, límite, CSV y borrado |
| Query Report (SQL guardado) | Implementado | `ferris-report` valida el SQL como una sola sentencia de solo lectura y lo ejecuta con permisos, tope de filas y deadline; el Desk lee la definición por `GET /api/report/{name}`, pinta los `:placeholders` declarados y ejecuta por `/api/report/{name}/run` sin ver el SQL. CSV por `/api/report/{name}/export`. |
| Script Report (Rhai) | Implementado | `ferris-script` ejecuta el `script` del `Report` en un sandbox Rhai (sin imports, `eval` ni sistema; límites de operaciones, pila, tamaño y 2 s) en `spawn_blocking`. `query(sql)` pasa por `ReportEngine` con el `ref_doctype` del informe, así que sigue siendo una sola sentencia de solo lectura con tope de filas, deadline y permiso `Report`. `GET /api/report/{name}` no publica ni el SQL ni el script y declara `filters: []`. La exportación reutiliza `export_rows`. |
| Custom Report | No | el panel lo lista y lo declara no ejecutable; no hay un runner de JavaScript/Python. |
| Dashboard con widgets y edición de layout | Implementado | dashboards de app, host widgets y grid |
| Dashboard Chart / Number Card / Quick List como catálogo | Parcial | DocTypes y widgets host; los workspace blocks pintan chart, number card y quick list con datos reales cuando la fila existe. Falta builder visual y series/group-by: el chart muestra un agregado, no una serie. |
| Print Center (formato, salida, papel, preview) | Implementado | diálogo del formulario sobre `/api/print/formats`, `/api/print/preview` y `/api/print/{doctype}/{name}` |
| Print Format Builder / editor visual | No | sin constructor: el `Print Format` se edita en el formulario genérico (engine, plantilla, parámetros, papel y orientación) |
| Impresión HTML/PDF, papel y orientación | Implementado | `ferris-print`: engine Jinja/Typst, formatos guardados, preview simple y descarga |
| Letterhead, watermark y print styles | No | retirados del motor y de la API: sin DocType `Letterhead`, sin cabecera/pie/logo, sin watermark ni presets |

## Datos y colaboración

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Data Import CSV/JSON | Implementado | diálogo + endpoint con asignación visual de columnas y vista previa |
| Data Export CSV/JSON | Implementado | export cliente y endpoint del servidor |
| Bulk Update | Implementado | selección → campo/valor |
| Bulk Delete | Implementado | confirmación + progreso |
| Attachments, gallery, files | Implementado | subida, descarga, borrado |
| Comments, replies, likes, assignments, shares, tags | Implementado | panel de engagement |
| Activity timeline | Implementado | `FormEngagement` |
| Document versions / restaurar versión | Implementado | historial con diff por campo y restauración mediada por el motor (`/api/resource/{doctype}/{name}/versions`) |
| Form Tour conditions (`next_condition`) | Parcial | contrato leído; no se evalúa JS arbitrario por CSP |
| Import column mapping wizard | Implementado | asignación columna → campo, ignorar columnas y mapping inicial por fieldname/etiqueta |

## Sitio público (CMS)

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Web Page, Website Settings y rutas | Implementado | DocTypes `Web Page`/`Website Settings`; el sitio público resuelve rutas, metadatos, `robots.txt`/`sitemap.xml` y los ajustes (`title_prefix`, `head_html` con allowlist, `footer_html`, favicon, `meta_image`, analítica como `meta` validada). El preview admin vive en el formulario; el contenido se edita con el editor de texto genérico, sin builder visual. |
| Blog (Blog Post) | No | `ferris-website` conserva un modelo `Blog` en memoria para pruebas; no hay DocType `Blog Post`, persistencia ni rutas públicas. |

## Administración

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Usuarios, roles, Role Profile, invitaciones, MFA | Implementado | Core + Ajustes |
| Sesiones, contraseña, API keys | Implementado | Ajustes → Seguridad |
| Role Permissions / Custom Permissions | Implementado | Ajustes → Permisos |
| User Permission editor | Implementado | el DocType `User Permission` es la superficie: lista y form genéricos; Ajustes → Permisos enlaza a ellos |
| Constructor de DocTypes, campos, módulos, borrado seguro | Implementado | Ajustes → DocTypes |
| Customize Form, Custom Field, Property Setter | Implementado | layout editor + APIs |
| Workspace / Sidebar editor compartido | Implementado | el `Workspace` DocType es la fuente: su lista/form genéricos editan label, module, links, shortcuts y bloques, y `PUT /api/workspace/{name}` regenera `content` para todos los usuarios admitidos. Ajustes → Workspaces es la lista de gestión, no un segundo editor (ADR 0009/0011). |
| Client Script | Parcial | el DocType se crea/edita como dato y `GET /api/scripts/client/{doctype}` (autenticado) devuelve los `name`/`script` enabled para ese DocType. El servidor no los ejecuta; la carga en el Desk va en otra tanda y la CSP sigue sin `unsafe-eval`. |
| Server Script | Implementado | Rhai en `ferris-script`: las filas `DocType Event` corren en los hooks Before/After Insert/Save/Submit/Cancel/Delete y las `API` se declaran como `/api/method/script.<script_name>` (owner `server-script:<name>`). El catálogo se lee como sistema y se recarga al guardar/borrar una fila; solo `System Manager` puede crearlo. Sin DB, red, ficheros ni runtime para el script. |
| System Console | Parcial | `GET /api/console/methods` y `POST /api/console/query` (solo `System Manager`/`Administrator`, solo lectura): una sentencia `SELECT`/`WITH` por el runner de `ferris-report`, 100 KiB, 10 000 filas, 15 s y 10 consultas/minuto por usuario. Pantalla `/desk/console` (editor SQL, límite, resultados dinámicos, catálogo de métodos con insertar/copiar y `Ctrl`/`Cmd`+Enter) enlazada desde Ajustes. No ejecuta JavaScript/Python, no guarda historial y no exporta (ADR 0012). |
| Settings generales, tema, idioma, notificaciones | Implementado | Ajustes |
| Sistema de logs / errores / health | Implementado | `/health`, Error Log, logs de cliente |

## Prioridad siguiente

Solo queda lo que el producto no ejecuta hoy:

1. **Workspace dock v16 y My Space**: selector de módulos/apps y página personal;
   las workspace pages, Manage Workspaces y la sección compartida de sidebar ya
   están.
2. **Script runner**: Script Report/Custom Report. El runner SQL de Query Report
   y la consola ya existen; Client/Server Script siguen **declarados no
   ejecutables** por CSP y por el registro de `/api/method`.
3. **Email**: UI de inbox/redacción, adjuntos salientes y entrantes, unsubscribe
   público y carpetas IMAP.
4. **Portal y CMS**: subida de adjuntos, formularios multi-paso, editor visual
   de páginas y blog persistente (`Blog Post`).
5. **Workspace charts**: series/group-by si se busca paridad con Dashboard
   Chart; hoy cada bloque pinta un agregado real, no una serie inventada.

La regla es la misma en todos: el servidor es el único que valida y escribe;
la UI no simula una feature que el backend no pueda ejecutar.
