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
| M2 | **Lista**: filtros avanzados/rápidos, columnas, vistas guardadas, export/print, engagement | Paridad con `list_service`/`view_core` |
| M3 | **Formulario**: tablas hijas, todos los tipos, sidebar, barra superior, layout | Paridad con `form_service` |
| M4 | **Colecciones**: kanban, calendario, gantt, árbol, informe | Paridad con las cuatro vistas |
| M5 | **Dashboard** + escritorio con tiles + widget host | Paridad con `views/dashboard` y `desk/desktop` |
| M6 | **Ajustes**: doctype builder, permisos, DocPerm, seguridad | Paridad con `views/settings_*` |
| M7 | **Extensiones** y sitio público | Slots 1:1 y custom elements montados |
| M8 | **Auditoría** | Diff de rutas, de clases CSS, de claves i18n y de tests de accesibilidad |

M1 no entrega producto terminado; entrega la estructura para que M2–M7 no
inventen una segunda navegación ni un segundo sistema visual.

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
