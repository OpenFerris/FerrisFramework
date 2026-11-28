# ADR 0003 — Paridad del Desk en SolidJS

Estado: **completado** (2026-11-28); se conserva como registro del plan y de
las medidas de la migración.
Ámbito: `ferris-desk-web/` frente a `ferris-web/` (Leptos).

> **Nota (ADR 0005).** El Desk adoptó Solid UI con el tema Vega. La paridad
> **estructural y de comportamiento** con el Desk Leptos se mantiene y se
> verifica; la paridad **pixel a pixel** de colores, radios y tipografía queda
> sustituida por el tema Vega. La geometría de la lista conserva sus medidas.

> **Actualización (2026-11-28).** El Desk Solid está completo. Este documento
> conserva el plan y las medidas de la migración; el estado final vive en ADR
> 0005 (Solid UI), ADR 0006 (Lucide y movimiento) y ADR 0007 (sin slots). En
> particular, el punto 6 de §1 y el «M7 aplazado» de §5 quedan superados: M7 se
> entregó con páginas de app, dashboards/widgets de código y `form.view`, **sin**
> portar los slots. Los límites de §7 sobre sesiones, contraseña y borrado de
> DocType también están implementados.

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

> **Superado (2026-11-28).** M7 se entregó con el modelo que fija ADR 0007:
> páginas de app, dashboards/widgets de código, `form.view` y assets de app. Los
> slots del Desk Leptos **no** se portan; el JS de la app modifica el DOM con el
> contrato estable de ADR 0007. El texto siguiente se conserva como registro de
> la decisión de 2026-11-25.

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

## 9. Segunda verificación medida (2026-11-26)

Repetida contra `dcaa0b7` con Chromium (CDP), `ferris serve --site parity`
sobre SQLite y el Desk Leptos reconstruido desde el mismo árbol. El listado y
el formulario se miden en la misma sesión y a 1440×900.

| Comprobación | Solid | Leptos |
|---|---|---|
| Login, crear (201), CSRF sin token (403), guardar, borrar (204) | OK | OK |
| Top bar / main / rail | 240 px, 1200, 1200×49 | idéntico |
| Tabla (ancho) | 1166 | 1166 |
| Fila / cabecera | 39 / 41 px | 39 / 40 px |
| Formulario: primer campo | `x=260, y=113, w=838, h=68` | idéntico |
| Tarjeta de la lista (alto) | 721 | 713 |
| Errores de consola | 0 | 0 (el reloj del `api/users.rs` ya no rompe la hidratación) |

Corregido en esta ronda:

- **El juego de iconos de la cáscara**: `iconFor` normalizaba `chevron-right` a
  `chevronright` y no lo encontraba, así que **todo icono con guion** (chevrones
  del rail, del workspace y del menú de usuario) se pintaba como el punto de
  «desconocido». La búsqueda conserva el nombre con guion y prueba además la
  forma compacta de los alias.
- **Barra de la lista**: acciones de recarga y exportación (iconos) y `+ New`
  con glifo; la selección convierte el primario en el menú de selección. El
  `⋯` ya no se pinta cuando el grupo está vacío (el Desk no lo tiene en lista).
- **Cuerpo de la lista**: se quedó con filtros, orden y columnas. El corazón de
  «sólo mis favoritos» pasó a la cabecera del resultado, donde el Desk lo pinta,
  y la exportación/recarga ya no aparecen duplicadas.
- **Cabecera de tabla**: la flecha de orden sólo en la columna activa (`↑`/`↓`);
  antes todas las columnas ordenables decían «ordenada».
- **Superficie y geometría**: la tarjeta de la lista es la del Desk (radio,
  borde, `bg-card`, `flex-1`) y la tabla la llena (`ferris-table--fill`); la
  fila mide 39 px en ambos. Las columnas usan `minmax(max-content, 1fr)`, así
  que un UUID se ve entero como en la tabla nativa del Desk.
- **Filtros rápidos**: el operador es el botón del Desk (`= eq`, `Aa like`, con
  su icono y menú) y el valor muestra `Value of <campo>`.
- **Orden**: el control es el grupo del Desk (flecha + desplegable con el campo
  activo). El `<select>` nativo enseñaba la primera opción (`Role`) aunque el
  orden fuera `Created`.
- **Formulario**: `Last edited by`/`Created by` resuelven el id a la persona
  (`lib/users.ts`, caché acotada con TTL, limpiada al cerrar sesión); un `Check`
  vuelve al chrome común (etiqueta arriba, casilla debajo).

Pendiente medido, por orden de valor:

1. **Vecinos y «me gusta» del documento**: `FormView` no los expone; exige
   efecto + campo en el core y regenerar el wasm. La barra sigue sin `<`/`>` y
   la cabecera de la sidebar sin el corazón.
2. **Campo `Tags`**: el Desk usa un combobox `Search or type a tag…`; el Solid
   conserva una lista + caja «Add». Es la mayor diferencia de estructura que
   queda en el formulario.
3. **Cabecera de la sidebar**: el Desk pinta un avatar de 32 px del workspace;
   el Solid, su glifo pequeño. El resto del chrome ya coincide.
4. **8 px de la tarjeta de la lista**: el contenido empieza en y=162 y no en
   y=170; el borde inferior coincide (883). El origen está en la altura de la
   barra de herramientas, no en la tabla.

## 10. El Desk servido es el Solid (2026-11-26)

El corte de servidor de ADR 0002 ya está hecho: `ferris serve --web` sirve
`ferris-desk-web/dist` y el Desk Leptos no se renderiza ni se enlaza. La
auditoría de paridad (`parity-audit.mjs`) y la comparación medida con Chromium
siguen usándose contra `ferris-web` como **referencia congelada**; las capturas
de `scripts/e2e-cdp.mjs` se pueden tomar contra el bundle servido
(`--solid http://127.0.0.1:<puerto>`) para verificar el flujo real de
producción (login, CSRF, guardado y borrado).


## 9. Tanda de pulido y verificación final (2026-11-26)

El servidor ya sirve la SPA: `ferris serve --site e2e --api --web` resolvió
`dist/`, `/`, `/desk`, `/login` y `/settings` a `index.html`, un asset
inexistente a **404** y `/api` a JSON. El E2E de Chromium corrió contra ese
binario, sin Vite y sin el Desk Leptos:

| Paso | Resultado |
|---|---|
| Login real | OK |
| `POST /api/resource/Role` con CSRF | **201** |
| Sin token | **403** |
| Editar y guardar desde el formulario | OK |
| Borrar | **204** |
| Errores de consola | **0** |

Medidas finales (1440×900), contra las del Desk Leptos:

| Región | Solid | Leptos |
|---|---|---|
| Sidebar | 240×900 | 240×900 |
| Top bar | 240,0 1200×49 | 240,0 1200×49 |
| Tabla | **257,170 1166×713** | **257,170 1166×713** |
| Cabecera | 40 | 40 |
| Primera fila | 210, 39 | 210, 39 |
| Primer campo | **260,113 838×68** | **260,113 838×68** |

Lo que añadió la tanda:

- **Core** proyecta `ListView.{page_size,selected,only_liked,bulk_failure}` y
  `FormView.{neighbors,liked,like_count,allow_print}` + dos comandos; los
  espejos de selección/fallos desaparecen.
- **Chrome**: barra por ruta con acciones secundarias, sidebar partido,
  notificaciones/SSE, buscador, tema/idioma, móvil, login/relogin y las claves
  i18n que el chrome necesitaba (catálogos en/es alineados).
- **Formulario**: Quill, marked, Leaflet y JsBarcode (lazy por campo), tablas
  hijas con meta real, prev/next, like, print, editor de layout ampliado.
- **Lista**: geometría exacta, filtros/tuplas del contrato, vistas guardadas,
  export CSV del Desk, engagement, estados; sin espejos.
- **Colecciones, dashboard y ajustes**: barridos contra sus fuentes, previews
  del host servidas desde `public/previews`, documents, permisos, MFA.
- **Rendimiento**: una ruta = un chunk (`lazy` + `Suspense`), vendor en chunks
  nombrados. El JS inicial bajó de **585 kB a 113 kB** (30 kB gzip); Quill
  (200 kB), Leaflet (149 kB), marked (38 kB) y JsBarcode (59 kB) solo se
  descargan al abrir ese campo.
- **Corrección deliberada**: el Desk Leptos hardcodea `Sí`/`No` en
  `display_value`; el Solid usa `components.list.filter.yes/no`, así que en
  inglés muestra `Yes/No` y en español `Sí/No`. Es la única divergencia visual
  intencionada y está cubierta por el catálogo.

Límites declarados que siguen abiertos: pestaña de eventos “What's new”, picker
de `Link`/usuario/etiqueta (hoy texto), acciones/Connections del DocType,
arrastrar en el editor de layout, `leaflet-draw`, detalle de progreso de borrado
masivo (`done/total` no está en la proyección) y la clave de test
`theme.forest.label`.


## 10. Cierre de la migración (2026-11-27)

La tanda anterior dejó una lista de huecos declarados. Esta los cierra todos
salvo la extensión M7, que sigue aplazada por decisión de producto (su modelo
cambia con el entorno JS que aún no existe):

- **Core**: `ListView.bulk_progress` (con `done`/`total`), `FormView.child_metas`
  y los efectos `Neighbours`/`Engagement`, de modo que el formulario ya no lee
  vecinos ni engagement por su cuenta; el adaptador responde con
  `NeighboursLoaded`/`EngagementLoaded`.
- **Formulario**: `DocPicker` real para `Link`, `Dynamic Link`,
  `Table MultiSelect`, etiquetas y usuarios (asignaciones/compartidos);
  `leaflet-draw` para dibujar en Geolocalización; acciones declaradas del
  DocType y panel de Connections; diálogos “Ir al campo” y “Documentos
  enlazados”; arrastrar para reordenar, exportación de fixtures por selección,
  pestañas de vistas y propiedades avanzadas del editor de layout; prefill de
  un documento nuevo desde `?<campo>=<valor>` (calendario y árbol).
- **Lista**: conmutador de vistas cuando el DocType ofrece más de una, menú de
  exportación (página/selección) en la barra y banner de borrado con
  `done/total`.
- **Chrome**: pestañas de notificaciones, eventos y novedades sobre
  `GET /api/events`; menús en cascada del conmutador de workspace; cajón móvil
  alineado con `mobile_nav.rs`.
- **Dashboard**: publica título, insignia y acciones en la barra compartida
  (Editar/Guardar/Cancelar/Añadir/Configuración/Restaurar), con el modo
  pantalla completa que oculta la barra lateral y la navegación inferior; los
  parámetros de widget usan los mismos controles que el formulario (Quill,
  marked, Leaflet, firma, adjuntos, Link); las previews del host se sirven
  desde `public/previews` y el tablero ya no lleva padding propio.
- **Ajustes**: tarjeta “Móvil” con las preferencias por dispositivo, aplicadas
  en vivo mediante un evento (sin recargar).
- **Informe**: el CSV vuelve a ser el de la página cargada
  (`report_view.rs:212`), con la misma coma y la misma guarda de fórmulas.
- **i18n**: barrido del formulario y de las pantallas restantes; las claves
  nuevas viven en los catálogos de FerrisCore (`en`/`es` con el mismo conjunto).
  `ferris-desk-web/scripts/i18n-audit.mjs` lo comprueba en CI y
  `parity-audit.mjs` sigue midiendo CSS, tokens, clases y rutas.
- **Build**: `sh ./build` construye primero los artefactos wasm, después la SPA
  y por último el binario; `ferris dev` intenta el wasm y avisa (no falla) si
  falta `wasm-bindgen`.

Verificación final (Chromium/CDP contra el binario que sirve `dist`, sin Vite):
login, `POST` con CSRF **201**, sin token **403**, guardado del formulario y
borrado **204**; las ocho pantallas (dashboard, escritorio, ajustes, calendario,
kanban, árbol, gantt e informe) montan **sin alertas**; **0 errores de consola**.
La geometría se mantiene: tabla `257,170 1166×713`, cabecera 40, fila 39,
primer campo `260,113 838×68`, barra lateral 240 y barra superior 1200×49. El
modo pantalla completa del dashboard no se pudo ejercitar en este banco porque
no declara ninguna app/dashboard; el camino está implementado y tipado, no
medido.

El catálogo queda en **2709 claves** en `en` y `es` (207 añadidas en esta
tanda), con 891 claves literales usadas por la UI y `i18n-audit` verde.

Límites de esta medición (2026-11-27): los slots de extensión/custom elements y
los widgets de plugin (M7) estaban aplazados, y no existían endpoints de
borrado de DocType, sesiones activas ni cambio de contraseña. **Ya no son
límites:** M7 se entregó sin slots (ADR 0007) y `ferris-api` sirve
`/api/auth/sessions`, `/api/auth/password`, las API keys, el cambio de contraseña
y el borrado seguro de DocType, con UI en Ajustes. El test
`cargo test -p ferris-core --lib i18n` no se pudo ejecutar sin red (`wiremock`);
`i18n-audit` cubre el conjunto de claves y su paridad en ambos idiomas.
