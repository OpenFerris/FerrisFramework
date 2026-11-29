# Paridad con Frappe Framework — matriz de estado

Actualizado: 2026-11-28.

La referencia es el índice de <https://docs.frappe.io/framework/user/en/basics>
y las páginas de Desk, DocTypes, Form Tours, Workspaces, Sidebar, Report Builder,
Printing y Desktop. «Implementado» significa que hay una ruta de producto, no solo
una declaración de DocType. «Parcial» significa que el dato existe y hay UI para
una parte, pero falta el flujo completo. «No» es un gap declarado.

## Núcleo de datos

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| DocTypes, campos, tipos, child tables, Singles | Implementado | `ferris-schema`, `ferris-document`, constructor de DocTypes |
| DocTypes virtuales y Virtual DocField | Implementado | registro y engine |
| Naming series, `autoname`, `name` manual | Implementado | motor de naming |
| Metadatos, vistas por DocType, `title_field`, índices | Implementado | `/api/doctype/meta` |
| Permisos por rol, DocPerm, permlevel, shares | Implementado | `ferris-auth` + engine |
| User Permissions (narrowing por link) | Implementado | motor aplica reglas; alta/edición en el DocType `User Permission` |
| Auditoría de documentos / Version | Parcial | timeline de actividad; falta diff visual de versiones |
| Traducciones de metadatos y UI | Implementado | catálogos en/es + `/api/i18n` |
| Preferencias de usuario (tema, sidebar, móvil) | Implementado | campos del DocType `User` + `GET/PUT /api/auth/preferences`; `localStorage` solo cachea |
| REST de recursos, list, single, method | Implementado | `/api/resource`, `/api/single`, `/api/method` |
| Realtime, jobs y scheduler | Implementado | `ferris-realtime`, `ferris-jobs`, `ferris-scheduler` |
| Email transaccional y plantillas | Parcial | vertical `ferris-email`; falta inbox/gestión en el Desk |
| Web Forms y portal público | Parcial | backend completo: `Web Form Field` (selección/orden/label/`reqd`), flags `allow_multiple`/`allow_edit`/`show_list`/`success_url` (303 same-origin), `allow_guest` explícito, portal autenticado `GET/PUT/DELETE /api/website/forms/{name}/submissions[/{doc}]`, preview admin y `robots.txt`/`sitemap.xml`; falta la UI del portal en el Desk y la subida de adjuntos |

## Desk y navegación

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Desktop con apps/workspaces | Implementado | `/desk` con iconos, carpetas y arrastre |
| Dock de módulos y apps screen | No | la navegación actual usa workspaces/sidebar; falta el dock v16 |
| Sidebar por módulo, grupos y pin | Implementado | `src/app/sidebar*` |
| Sidebar personalizable (reorder/hide/reset) | Implementado | preferencias locales por usuario (`ferris.sidebar.preferences`) desde el menú de workspaces |
| Workspace pages con bloques (shortcuts, cards, charts, number cards, quick lists) | No | el `Workspace` DocType existe, falta el renderer/editor |
| Manage Workspaces, My Space, Reset to Standard | No | pendiente de la capa compartida |
| Búsqueda global, notificaciones, cuenta, tema, idioma | Implementado | paleta, panel, user menu |
| Móvil: bottom nav, drawer, rail y formularios | Implementado | E2E móvil |
| Atajos de teclado y tour guiado | Implementado | diálogo + `FormTour` |

## Vistas

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| List View: paginación, filtros, orden, columnas, selección | Implementado | tabla virtualizada |
| Form View: tabs, secciones, columnas, links, adjuntos, comentarios, PDF | Implementado | form actual + Print Center en esta ola |
| Form View: tours guiados | Implementado | `FormTour` + endpoint existente |
| Kanban, Calendar, Tree, Gantt | Implementado | vistas de colección |
| Report View básico con filtros, totales, CSV y print | Implementado | `/desk/:module/:doctype/report` |
| Report Builder (List Report guardable) | Implementado | definición versionada en `Report.query`; columnas, filtros, orden, límite, CSV y borrado |
| Query Report (SQL guardado) | Implementado | `ferris-report` valida el SQL como una sola sentencia de solo lectura y lo ejecuta con permisos, tope de filas y deadline; el Desk lee la definición por `GET /api/report/{name}`, pinta los `:placeholders` declarados y ejecuta por `/api/report/{name}/run` (sin ver el SQL) |
| Script Report / Custom Report (Python) | No | Ferris es Rust; requeriría un runner de scripts seguro |
| Dashboard con widgets y edición de layout | Implementado | dashboards de app, host widgets y grid |
| Dashboard Chart / Number Card / Quick List como catálogo | Parcial | DocTypes y widgets host; falta builder visual dedicado |
| Print Center (formato, salida, papel, preview) | Implementado | diálogo del formulario sobre `/api/print/formats`, `/api/print/preview` y `/api/print/{doctype}/{name}` |
| Print Format Builder / editor visual | Implementado | diálogo del formulario de `Print Format` con preview inline del servidor, selector de membrete/estilo, watermark y guardado por `PUT /api/resource/Print Format/{name}` |
| Impresión HTML/PDF, paper, orientación, watermark | Implementado | `ferris-print` |
| Letterhead y print styles | Implementado | DocType `Letterhead` (cabecera, pie, logo, `default`) aplicado por `Print Format`/`Print Settings`; `GET /api/print/presets` publica las plantillas integradas como estilos |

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

## Administración

| Feature de Frappe | Estado | Dónde / nota |
|---|---|---|
| Usuarios, roles, Role Profile, invitaciones, MFA | Implementado | Core + Ajustes |
| Sesiones, contraseña, API keys | Implementado | Ajustes → Seguridad |
| Role Permissions / Custom Permissions | Implementado | Ajustes → Permisos |
| User Permission editor | Implementado | el DocType `User Permission` es la superficie: lista y form genéricos; Ajustes → Permisos enlaza a ellos |
| Constructor de DocTypes, campos, módulos, borrado seguro | Implementado | Ajustes → DocTypes |
| Customize Form, Custom Field, Property Setter | Implementado | layout editor + APIs |
| Workspace / Sidebar editor compartido | No | usuario sí (en esta ola); capa “para todos” pendiente |
| Client Script / Server Script / System Console | Parcial | DocTypes y build workspace; falta editor/ejecución en el Desk |
| Settings generales, tema, idioma, notificaciones | Implementado | Ajustes |
| Sistema de logs / errores / health | Implementado | `/health`, Error Log, logs de cliente |

## Prioridad siguiente

1. Workspace pages + Manage Workspaces + capa compartida de Sidebar.
2. Runner de Script Report (el motor SQL ya existe; falta un ejecutor de
   scripts seguro) o mantenerlo declarado como no ejecutable.
3. Editor/ejecución de Client Script y Server Script + consola.
4. Inbox de email y Email Groups.
5. UI del portal/Web Forms en el Desk (el backend ya expone las rutas) y
   subida de adjuntos para formularios públicos.
6. Workspace pages con charts/shortcuts y capa compartida de sidebar.

La regla es la misma en todos: el servidor es el único que valida y escribe;
la UI no simula una feature que el backend no pueda ejecutar.
