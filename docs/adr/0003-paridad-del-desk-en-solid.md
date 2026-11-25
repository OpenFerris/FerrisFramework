# ADR 0003 — Paridad del Desk en SolidJS

Estado: **en ejecución** (rama `feature/desk-core-extraction`).
Ámbito: `ferris-desk-web/` frente a `ferris-web/` (Leptos).

## 1. Qué significa «migrado igual»

La migración no es «una app que hace lo mismo». Es el mismo producto:

1. **Mismas rutas.** La tabla de `ferris-web/src/app/routes.rs` completa,
   incluidas las heredadas (`/report/:name`, `/kanban/:doctype`, …) y la
   catch-all de apps.
2. **Mismo chrome.** Rail de 16 rem, barra superior, menú de usuario, panel de
   notificaciones, buscador global, selector de tema e idioma, cajón y barra
   inferior en móvil, escritorio con tiles arrastrables.
3. **Mismos estilos.** Los tokens de `style/tailwind.css` y las clases
   `.ferris-*` de `style/components.css` se portan tal cual; no se diseña una
   segunda interfaz. Sólo tokens semánticos, sin `dark:` ni paletas con tono.
4. **Mismas claves i18n.** Los textos salen de `/api/i18n` con las claves
   existentes (`components.*`, `desk.*`, `views.*`). Nada hardcodeado.
5. **Misma accesibilidad.** Foco, teclado, `aria-*`, estados vacío/carga/error.
6. **Mismo modelo de extensión.** Los 13 slots (`shell.header`,
   `form.toolbar.left`, `list.row.actions`, …) y los custom elements de las
   apps siguen montándose.
7. **Mismo contrato de datos.** Metadatos y reglas del core; la UI no valida
   ni decide permisos.

## 2. Estado real (2026-11-25)

Medido, no estimado: `ferris-web` son ~55 000 LOC de Desk Leptos (más 20 500 de
`ferris-web-ui`); `ferris-desk-web` son ~4 500 LOC incluyendo CSS. La cobertura
funcional es menor que la de líneas porque el chrome y las vistas especiales
pesan poco en LOC y mucho en producto.

| Área | Estado | Falta |
|---|---|---|
| Lista genérica | **Parcial** | Filtros avanzados y rápidos, selector de columnas persistido, vistas guardadas escritas, export/print, likes/comentarios por fila, detalle de fallos de borrado masivo |
| Formulario genérico | **Parcial** | Tablas hijas editables, picker de `Link`, editor rico, adjuntos/galería, geolocalización, firma, color, contacto, `Widget`, `fetch_from`, barra superior completa, sidebar de comentarios/actividad/asignaciones/adjuntos, tour, modo de edición del layout, diálogos de export/print, atajos, guarda de salida |
| i18n | **Parcial** | Selector de idioma y persistencia por cuenta |
| Sesión y autenticación | **No** | `/login`, MFA, OAuth, relogin, refresco de sesión |
| Chrome del Desk | **No** | Sidebar/workspaces, top bar, menú de usuario, notificaciones (SSE), buscador global, diálogo de tema, navegación móvil, escritorio con tiles, aviso de anuncio |
| Rutas especiales | **No** | `/desk` (desktop), `/login`, `/report/:name`, `/kanban/:doctype`, `/calendar`, `/tree/:doctype`, `/gantt/:doctype`, `/settings/*`, `/{*rest}` de apps, `/desk/.../layout` |
| Kanban / Calendario / Gantt / Árbol | **No** | Las cuatro vistas completas |
| Informe | **No** | Contadores, filtros, totales, exportación |
| Dashboard | **No** | Grid, widgets `host.*`, estilos, drawer, parámetros, dashboard documental |
| Ajustes | **No** | General, constructor de DocTypes, permisos, DocPerm, seguridad |
| Widget host | **No** | `host.stat`, `host.trend`, `host.table`, elementos de app |
| Extensiones | **No** | 13 slots, custom elements, shadow DOM, loader de assets, librerías vendor (Leaflet, Quill, JsBarcode, marked) |
| Sitio público dentro del Desk | **No** | Páginas del CMS, blog, formularios web, portal |

## 3. Hitos

| # | Hito | Criterio de salida |
|---|---|---|
| M1 | **Marco**: sesión/login/MFA/OAuth/relogin, shell (sidebar, top bar, menú, notificaciones, tema, idioma, móvil), tabla de rutas completa, i18n/tema/site-settings | **Hecho** (2026-11-25): 20 tests, typecheck y build verdes; rutas y chrome 1:1, vistas no migradas explícitas |
| M2 | **Lista**: filtros avanzados/rápidos, columnas, vistas guardadas, export/print, engagement | **Hecho** (2026-11-25): paridad con `list_service`/`view_core`; mirrors de selección/fallos declarados |
| M3 | **Formulario**: tablas hijas, todos los tipos, sidebar, barra superior, layout | **Hecho** (2026-11-25): paridad con `form_service`; picker de Link, mapa y Quill quedan como widgets |
| M4 | **Colecciones**: kanban, calendario, gantt, árbol, informe | **Hecho** (2026-11-25): las cinco vistas con sus modelos portados |
| M5 | **Dashboard** + escritorio con tiles + widget host | **Hecho** (2026-11-25): grid 12 columnas, estilos, widgets `host.*`, escritorio; widgets de plugin esperan M7 |
| M6 | **Ajustes**: doctype builder, permisos, DocPerm, seguridad | **Hecho** (2026-11-25): cinco secciones; sesiones activas y cambio de contraseña no existen en el servidor |
| M8 | **Auditoría** | Diff de rutas, de clases CSS, de claves i18n y de tests de accesibilidad |
| M7 | **Extensiones** y sitio público — **aplazado al final** | Slots y custom elements montados, contra el modelo que salga del entorno JS (ver §5) |

M1 no entrega producto terminado; entrega la estructura para que M2–M7 no
inventen una segunda navegación ni un segundo sistema visual.

## 5. M7 aplazado: el sistema de extensiones va a cambiar

Decisión (2026-11-25): **M7 no se construye contra el modelo actual**. La
incorporación de un entorno JavaScript para las apps implica revisar el sistema
de extensiones, y portar ahora los 13 slots, el loader de assets y los custom
elements sería trabajo que habría que deshacer.

Lo que **no** se hace en M2–M6:

- No se implementan slots (`shell.header`, `form.toolbar.*`, `list.row.actions`,
  …), ni `ui-extensions`, ni el loader de `<script>`/`<style>` de apps.
- No se replica el contrato de custom elements ni el shadow DOM del host
  Leptos.
- No se inventan hooks de cliente (`on_load`, `on_change`, `before_save`).

Lo que **sí** se deja preparado en M2–M6, para que M7 sea barato:

- Los puntos de montaje son componentes con nombre y props explícitas (por
  ejemplo `FormToolbar` con huecos izquierdo/derecho), no lógica de plugin
  incrustada en la página.
- Las páginas no asumen de dónde sale un widget: el dashboard ya resuelve cada
  instancia por un `WidgetHost` propio, que M7 sustituirá o completará.
- Nada de la UI decide validación, permisos ni guardado; eso sigue en el core
  y en el servidor, así que un script de cliente no puede saltárselo.

Preguntas que debe cerrar el diseño del entorno JS antes de M7:

1. **Aislamiento**: worker, iframe o shadow DOM; qué impide que un script lea
   la sesión o el DOM del Desk.
2. **Ciclo de vida**: qué hooks existen (`on_load`, `on_change`, `before_save`)
   y cuáles son sólo presentación. Los `before_save`/`validate` del servidor
   siguen siendo la autoridad.
3. **Capacidades**: qué puede pedir un script (red, almacenamiento, documentos)
   y cómo se concede; el host WIT actual ya tiene un modelo de capacidades que
   conviene no duplicar con otra semántica.
4. **Assets y versiones**: cómo se cargan, cachean y revocan; qué pasa si el
   script falla o tarda.
5. **Relación con las apps WIT**: ¿dos mecanismos (servidor + cliente) o uno
   con dos caras? Si son dos, tienen que compartir el descriptor.

Hasta que exista esa decisión, M7 queda al final y el Desk Solid no anuncia
extensiones: las vistas no migradas y los widgets de plugin se declaran como
tales.

## 4. Restricciones

- La UI no reimplementa reglas: `eval_rule`, validación y permisos siguen en el
  core o en el servidor.
- Un solo `fetch`: `src/lib/effects.ts` (más la carga de sesión/catálogo del
  marco).
- Los tipos vienen de `bindings/`; no se escriben DTOs a mano.
- Una vista no migrada se declara como tal. No se rellena con datos falsos ni
  se deja un 404 silencioso.

### Excepción conocida de M1

`src/app/types.ts` espeja a mano `WebUser`, `DeskLayout`/`DeskModule`/
`DeskSidebarEntry`, `SiteSettings`, `Notification` y `ThemeSpec`. Son contratos
de FerrisCore y `ts-rs` solo cubre los DTO de este repositorio; la alternativa
—generarlos con `openapi-typescript` desde `/api/openapi.json`— necesita que el
documento OpenAPI se pueda emitir sin arrancar el servidor. Hasta entonces el
espejo es explícito, con parsers defensivos y sin lógica de negocio, y el README
lo señala. No se considera paridad completa de tipos hasta que se genere.


## 6. Estado de ejecución (2026-11-25)

El Desk Solid cubre M1–M6. Rutas cableadas en `src/App.tsx`: `/`, `/desk`,
`/desk/:module/:doctype[/new|/list|/kanban|/calendar|/tree|/gantt|/report]`,
`/desk/:module/:doctype/:name` (formulario o dashboard según `DynMeta.view`),
`/report/:name`, `/kanban/:doctype`, `/calendar[/:doctype]`, `/tree/:doctype`,
`/gantt/:doctype`, `/settings[/…]` y la catch-all de apps.

Verificado: `npm run typecheck` limpio; **172 tests** en 15 archivos; `vite
build` con CSS 102,6 kB (16,8 gzip) y JS 576,2 kB (156,6 gzip). Un solo `fetch`
en todo el front (`effects.ts`, incluido el transporte binario de
`rawRequest`); sin colores literales fuera de `tokens.css`.

Deuda declarada, por orden:

1. **Mirrors de `ListView`**: selección, fallos de bulk y `only_liked` no
   viajan en la vista. La corrección es proyectarlos desde el core, no
   mantenerlos en TS.
2. **Metadato hijo en `FormView`**: las tablas se editan con columnas derivadas
   de las filas cuando `/api/doctype/meta/<hijo>` no ha llegado. Debe venir en
   la vista.
3. **Widgets pendientes**: picker de `Link` (hoy identificador), mapa de
   Geolocalización, Quill/JsBarcode/Leaflet reales, widgets de plugin (M7).
4. **i18n del chrome**: las cadenas nuevas del Desk Solid usan `tOr` con
   fallback inglés; faltan claves en el catálogo de Core.
5. **Tipos de Core espejados** (`src/app/types.ts`, engagement): sustituir por
   generación desde OpenAPI cuando el documento se pueda emitir sin servidor.
6. **Rendimiento**: la build inicial carga todas las páginas; el siguiente
   paso es `lazy()` por ruta con un presupuesto de bundle en CI.


## 7. Auditoría visual (M8, 2026-11-25)

`ferris-desk-web/scripts/parity-audit.mjs` es la prueba, no la promesa:

```
OK   components.css: 631 declarations, identical
OK   tokens: 46 names and values identical
OK   .fd-* classes: none left
OK   ferris-* classes: 80 used, all defined or documented hooks
OK   routes: 14 Leptos paths covered (+ /desk/:module/:doctype/new)
```

Lo que se corrigió para llegar ahí: cabeceras de página, banners de feedback,
estados vacíos, campos (`ferris-field`/`ferris-label` y el orden error→ayuda),
secciones y grid responsivo 1–4 columnas, pestañas con el primitivo del Desk,
botones-enlace, `select`, código inline, skip link con utilidades y toasts
portados de leptoaster. `legacy-fd.css` (800 líneas) se eliminó.

Límites de esta auditoría: compara **CSS, tokens, clases y rutas**, no píxeles.
No sustituye una captura visual en navegador (no hay navegador headless en el
contenedor), y no cubre comportamiento con backend real. Las diferencias
funcionales que quedan (picker de `Link`, mapa, Quill, JsBarcode, widgets de
plugin) están en §6.


## 8. Verificación con navegador real (2026-11-25)

`ferris-desk-web/scripts/e2e-cdp.mjs` conduce Chromium (CDP, sin Playwright)
contra un `ferris serve` real con SQLite y el Desk Leptos en el mismo origen de
sesión. Resultado de la última ejecución (1440×900):

| Comprobación | Resultado |
|---|---|
| Login (usuario real, cookie + CSRF) | OK |
| `POST /api/resource/Role` con token | **201** |
| `POST` sin token | **403** |
| Guardar desde el formulario Solid y leerlo por API | OK |
| Borrar | **204** |
| Sidebar / top bar / main | 240 px / 1200×49 / 1200, idénticos |
| Primer campo del formulario | `x=260, y=113, w=838, h=68` en **ambos** |
| Sidebar del formulario | 18 rem en ambos |
| Tabla de lista | Solid `x=256, y=157, w=1168`; Leptos `x=257, y=170, w=1166` |

Lo que se corrigió a raíz de esta verificación: ancho del rail (16→15 rem),
`.ferris-desk-sidebar__panel`/`.ferris-topbar`/items, barra de ruta única
(el formulario publica estado/acción/menú en la barra del shell; la lista
publica `New` + menú), grid `1fr/18rem` del formulario, sidebar de 18 rem con
ID/Assign/Attachments/Tags/Share/Last edited, comentarios bajo los campos,
`p-4` y sin `h1` en la lista, cabeceras de tabla sin mayúsculas, `Sí/No` como
el Desk, sin línea/footer de “loaded”, sin menú de fila, chevrons de carpeta y
altura completa de la tabla.

Pendiente conocido:

- La tabla de la lista queda 13 px más arriba y su tarjeta es de altura de
  contenido, no `h-full` (el Desk la estira).
- La barra de la lista pone refresh/export en el menú `⋯`; el Desk los pinta
  como iconos. El `+ New` sí coincide.
- Faltan prev/next y el corazón del documento en el formulario (`FormView` no
  trae vecinos ni like), y el “Last edited by” muestra el id hasta que se
  resuelva el nombre.
- **Bug preexistente del Desk Leptos**: al hidratar en wasm32 el `owner` de una
  fila dispara `Instant::now()` y el hook de pánico registra “time not
  implemented on this platform”. Se corrigió `api/users.rs` (reloj portable);
  la cadena de pánico restante está en el Desk que se retira y no bloquea la
  comparación (la tabla se pinta).
