# Refactor del Desk — archivos > 600 líneas (cerrado)

Actualizado: 2026-11-29. Medido con
`git ls-files 'src/**' | xargs wc -l` dentro de `ferris-desk-web/`.

`AGENTS.md` §9 pide que ningún archivo de código crezca por encima de 600
líneas. La tanda de extracción se ejecutó con el comportamiento congelado: solo
se movió código, se ajustaron imports y se conservaron las pruebas existentes.

## Resultado

Todo el código TypeScript/TSX queda por debajo de 600 líneas. Solo superan el
umbral los dos catálogos de estilos, que no contienen lógica y quedan excluidos
por la propia regla:

| Archivo | Líneas | Naturaleza |
|---|---:|---|
| `src/styles/app.css` | 1175 | tokens, temas y clases del Desk |
| `src/styles/components.css` | 801 | catálogo `.ferris-*` |

## Extracciones realizadas

| Archivo original | Antes | Después | Módulos nuevos |
|---|---:|---:|---|
| `src/pages/FormPage.tsx` | 1549 | 401 | `pages/form/` (loader, acciones, proyección, tours, atajos) + `FormBody`, `FormBanners`, `FormSkeleton`, `form-helpers` |
| `src/components/form/LayoutEditor.tsx` | 1451 | 569 | `layout-history`, `layout-drag`, `layout-fields`, `layout-field-editing`, `LayoutCanvas`, `LayoutCustomFields`, `LayoutInspector`, `LayoutToolbar` |
| `src/components/form/FormSidebar.tsx` | 982 | 592 | `form/sidebar/` (una sección por archivo, fila, procedencia y helpers) |
| `src/components/form/fields/special.tsx` | 905 | 24 | `fields/{color,geolocation,signature,barcode,attach,static,widget}.tsx`; `special.tsx` es barrel |
| `src/components/settings/DocTypeBuilder.tsx` | 892 | 574 | `doctype-picker`, `doctype-delete`, `doctype-identity-fields`, `doctype-layout-fields` |
| `src/components/ui/sidebar.tsx` | 752 | 404 | `sidebar-context`, `sidebar-menu` |
| `src/lib/effects.ts` | 717 | 58 | `effects/{transport,persist,toast,hooks,form,list}`; fachada compatible |
| `src/lib/form-layout.ts` | 699 | 332 | `form-values`; fachada compatible |
| `src/pages/DesktopPage.tsx` | 689 | 575 | `pages/desktop/{arrange,use-folders}` |
| `src/lib/settings.ts` | 676 | 21 | `field-types`, `doctype-draft`, `doctype-diff`; fachada compatible |
| `src/app/notifications-panel.tsx` | 664 | 464 | `notifications-events`, `notifications-whats-new`, `notifications-settings` |
| `src/components/dashboard/model.ts` | 650 | 468 | `dashboard/{types,layout}`; fachada compatible |
| `src/pages/ListPage.tsx` | 650 | 335 | `pages/list/use-list-view` |
| `src/components/settings/api.ts` | 639 | 218 | `api-core`, `catalogue`, `doctype-api`, `mfa`; fachada compatible |
| `src/components/dashboard/DashboardGrid.tsx` | 637 | 332 | `dashboard/use-layout` |
| `src/pages/CalendarPage.tsx` | 623 | 403 | `pages/calendar/{use-calendar,CalendarSkeleton}` |
| `src/components/collections/report/SavedReportsSection.tsx` | 618 | 80 | `report/use-saved-reports` |
| `src/app/top-bar.tsx` | 604 | 518 | `top-bar-nav`, `switcher-menu` |
| `src/components/dashboard/WidgetHost.tsx` | 600 | 226 | `dashboard/HostBodies` |

## Reglas que se mantuvieron

1. Sin cambio de comportamiento: los bloques movidos se compararon contra
   `HEAD` y solo cambiaron imports, firmas de export y el envoltorio del hook.
2. Las fachadas (`effects`, `form-layout`, `settings`, `model`, `api`)
   reexportan la misma superficie pública; ningún consumidor cambió de import.
3. Las pruebas se movieron con el código que cubren; no se reescribieron
   aserciones.
4. Los componentes que necesitan estado compartido lo declaran en su hook y la
   vista conserva el pintado; no se añadieron reglas de negocio al cliente.
5. Cada archivo nuevo queda por debajo de 600 líneas.

## Verificación

`bun run typecheck`, `bun run test` (55 archivos / 526 pruebas),
`bun run build` y `bun scripts/i18n-audit.mjs` verdes tras cada tanda y al
cerrar el conjunto. La extracción no cambió clases, tokens, rutas ni textos.
