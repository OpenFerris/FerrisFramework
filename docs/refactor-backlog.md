# Backlog de refactor — archivos > 600 líneas del Desk

Actualizado: 2026-11-29. Medido con
`git ls-files 'src/**' | xargs wc -l` dentro de `ferris-desk-web/`.

`AGENTS.md` §9 pide que ningún archivo crezca por encima de 600 líneas o que la
excepción se justifique. Este documento es esa justificación pendiente: los
archivos de abajo ya superan el límite y **no se refactorizan en la misma tanda
que la funcionalidad**. Partir un módulo mientras se cambia lo que hace mezcla
dos causas de regresión (una extracción mal medida y un cambio de
comportamiento) y deja un `git blame` que ya no distingue la una de la otra. La
extracción va en su propio cambio, con el comportamiento congelado y las pruebas
actuales como red.

## Criterio

1. Sin cambio de comportamiento: solo mover código y ajustar imports.
2. Un archivo por cambio (o dos como mucho si comparten pruebas).
3. Las pruebas se mueven con el código que cubren; no se reescriben.
4. Si la extracción obliga a exportar estado interno, se declara en el PR y se
   revisa antes de seguir.
5. Se vuelve a medir al cerrar el cambio; el archivo debe quedar por debajo de
   600 líneas o con una razón escrita.

## Inventario

| Archivo | Líneas | Qué contiene hoy | Extracción propuesta |
|---|---:|---|---|
| `src/pages/FormPage.tsx` | 1526 | Orquestación del formulario genérico, barra superior, guardado, skeleton y helpers de layout | `FormSkeleton`, los banners de error/aviso que hoy son `Show`/`Notice` inline y los helpers de layout (`sectionGridClass`, `isDesktop`, `readTitleField`) a `components/form/`; la página queda como cableado de estado y efectos |
| `src/components/form/LayoutEditor.tsx` | 1451 | Editor de layout con historial, arrastre y edición de secciones/columnas | `layout-history.ts` (pila undo/redo y `HistoryOp`), `layout-drag.ts` (drop, indicadores) y el editor visual como componente de pintado |
| `src/components/form/FormSidebar.tsx` | 982 | Panel lateral con cuatro secciones: asignar, adjuntos, etiquetas y compartir | Una carpeta `form/sidebar/` con un componente por sección y los helpers de fecha/iniciales en un módulo compartido |
| `src/components/form/fields/special.tsx` | 905 | Diez controles especiales: color, geolocalización, firma, barcode, adjunto, galería, HTML, heading, botón y widget | Un archivo por control (`fields/color.tsx`, `fields/geolocation.tsx`, `fields/signature.tsx`, `fields/attach.tsx`, `fields/barcode.tsx`, `fields/static.tsx`); `special.tsx` queda como barrel |
| `src/components/settings/DocTypeBuilder.tsx` | 892 | Constructor de DocTypes en un solo componente: catálogo de tipos, búsqueda de DocTypes existentes, borrador, diff y borrado con confirmación | `doctype-delete.tsx` (armado, confirmación y `deleteForce`) y `doctype-picker.tsx` (búsqueda y apertura de un DocType guardado); el contenedor conserva el borrador y el guardado |
| `src/components/ui/sidebar.tsx` | 752 | Primitiva generada de Solid UI: contexto, provider y subcomponentes | `sidebar-context.ts` (contexto y `useSidebar`) + el resto en el mismo archivo; es una primitiva generada, así que la extracción se hace en sitio y se anota en ADR 0005 |
| `src/lib/effects.ts` | 717 | Único `fetch`: transporte, errores, persistencia y toasts | `effects/transport.ts` (fetch, timeout, `FetchOutcome`), `effects/persist.ts` (`readPersisted`/`writePersisted`) y `effects.ts` como fachada |
| `src/lib/form-layout.ts` | 699 | Coerción de números/fechas y proyección de secciones del formulario | `form-values.ts` (números, datetime local) y `form-layout.ts` (proyección) |
| `src/pages/DesktopPage.tsx` | 689 | Grid de workspaces, arrange mode (arrastre, menú de mover/ocultar), apertura de carpetas y estado de la barra | `desktop/arrange.ts` (arrastre y movimientos) y `desktop/use-folders.ts` (apertura y miembros); los diálogos ya viven en `components/desktop/FolderDialogs` y la página conserva la carga |
| `src/lib/settings.ts` | 676 | Catálogo de tipos de campo, borrador de DocType y parseo del wire | `field-types.ts` (catálogo y `needsOptions`) + `doctype-draft.ts` (borrador y parseo) |
| `src/app/notifications-panel.tsx` | 664 | Panel/hoja de notificaciones con eventos, novedades y ajustes | `notifications-events.tsx`, `notifications-whats-new.tsx` y el contenedor |
| `src/components/dashboard/model.ts` | 650 | Tipos del dashboard, matemática de grid y parseo de widgets | `dashboard/types.ts` y `dashboard/layout.ts` (placement, sizing, columnas) |
| `src/components/settings/api.ts` | 639 | Carga del catálogo de desk/workspace, DocTypes guardados y MFA | `settings/catalogue.ts`, `settings/doctype-api.ts` y `settings/mfa.ts` |
| `src/components/dashboard/DashboardGrid.tsx` | 637 | Controlador del dashboard: snapshot, añadir/quitar widget, paleta, ajustes y guardar/restaurar layout | `dashboard/use-layout.ts` (snapshot, add/remove, `save`/`restoreLayout`); la vista y los paneles ya están extraídos (`DashboardBoard`, `WidgetPalette`, `WidgetSettings`, `BoardSettings`, `data.ts`), así que solo queda mover el estado |
| `src/pages/ListPage.tsx` | 624 | Cableado de la lista: carga de metadatos y `list_open`, comandos, filtros y vista guardada; la UI ya está en `components/list/` | `list/use-list-view.ts` (carga, comandos y `persist_key`/`saved.filters`); `parseSavedView` ya vive en `lib/list-filters`, así que el cambio es mover estado, no pintado |
| `src/pages/CalendarPage.tsx` | 623 | Calendario: carga de eventos, agrupación por día, ventana de la rejilla y diálogo de día | `calendar/use-calendar.ts` (carga, `byDay` y `gridWindow`) + `CalendarSkeleton`; `periodCells`/`periodWindow` ya son de `lib/` |
| `src/components/collections/report/SavedReportsSection.tsx` | 618 | Sección de informes guardados: lista, selección, ejecución de List/Query/Script Report, exportación, alta y borrado, con el estado de filtros y resultados | `report/use-saved-reports.ts` (carga, selección, `run`/`export` y errores) y dejar la sección como cableado de presentación; los parsers ya viven en `lib/report-builder.ts` y `lib/query-report.ts` |
| `src/app/top-bar.tsx` | 601 | Barra superior global: breadcrumb, buscador, notificaciones, cuenta, acciones de ruta y menú móvil | `app/top-bar-nav.ts` (crumbs, `backCrumb`/`parentCrumb` y estado de ruta) y mover `SwitcherMenu` a su componente; el archivo conserva el pintado de la barra |

## Notas

- Quedan fuera de la tabla `src/styles/app.css` (1175) y
  `src/styles/components.css` (801): son catálogos de tokens y clases, sin
  lógica, y el límite de líneas no aporta ahí. `src/components/dashboard/WidgetHost.tsx`
  (600) está justo en el umbral y entra en la siguiente medición;
  `src/components/form/PrintDialog.tsx` (488) salió al reducirse el diálogo de
  impresión.
- El orden de la tabla es el de tamaño actual, no el de prioridad. La prioridad
  la decide el siguiente cambio funcional que toque cada archivo: extraer justo
  antes de modificarlo es más barato que extraer a ciegas.
