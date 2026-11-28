# ADR 0007 — Sin puertos de extensión (slots)

- Estado: aceptado
- Fecha: 2026-11-28
- Relacionado: ADR 0003, ADR 0005, ADR 0006

## Contexto

El Desk Leptos resolvía las extensiones con **slots**: anclas declaradas por el
host (`shell.header`, `form.toolbar.left`, `list.before_table`, …) en las que el
servidor montaba custom elements de las apps. Era la forma de que una app
modificara una vista renderizada en servidor sin poder tocar su árbol.

El Desk de producto es un SPA: la app ya es JavaScript en el mismo documento y
puede consultar y modificar el DOM directamente. Reproducir los slots añade
anclas, shadow roots, un loader de assets por slot, reglas de `requires` y
pruebas de montaje para resolver un problema que en cliente no existe.

## Decisión

**No se portan los slots** (`shell.*`, `form.toolbar.*`, `form.*`,
`list.toolbar.*`, `list.before_table`, `list.row.actions`).

Se conservan las capacidades M7 que sí aportan algo en un SPA:

| Capacidad | Por qué se conserva |
|---|---|
| Páginas de app (`website.routes`, dashboard routes) | Necesitan una ruta y un elemento; el usuario no puede inventarlas desde JS sin un contrato de rutas. |
| Dashboards y widgets de código | El widget es datos (`Widget` DocType) con script/CSS; el host lo monta y le pasa parámetros. |
| Vista de documento declarada (`form.view`) | Sustituye el cuerpo del formulario por un elemento de la app; el resto del chrome y el guardado siguen siendo del host. |

Una app que quiera añadir un botón a la barra, una fila o un panel **lo hace
desde su propio JavaScript** sobre el DOM del Desk, con los ganchos estables de
la sección siguiente. No hay un punto de montaje que el host deba mantener.

## Contrato DOM estable para apps

Se documentan y mantienen estos ganchos (no son CSS de producto; son la API de
facto para scripts de app):

- `#root`, `#desk-main`, `#desk-search-results`, `#form-tabs`.
- `[data-slot="sidebar"]`, `[data-slot="sidebar-trigger"]`, `[data-slot="button"]`,
  `[data-slot="dialog-content"]`, `[data-slot="sheet-content"]`,
  `[data-slot="table"]`.
- `[data-name="FormField"]`, `#field-<fieldname>`, `[data-name="ListRow"]`,
  `[data-name="DesktopIcons"]`, `[data-name="DocPicker"]`.
- Los eventos propios del host: `ferris-document` en la vista custom y el
  `data-*` que ya publica el widget (`data-widget`, `data-component`,
  `data-label`, `data-params`).

Los scripts de app son código de primera parte del mismo origen: la CSP permite
`/plugins/...` como módulo, y el límite de confianza es el de la app instalada,
no un sandbox. Un cambio incompatible en estos ganchos es un cambio de contrato
y debe anunciarse en `CHANGELOG.md`.

## Consecuencias

- Menos superficie: desaparecen `UiSlot`, `UiHeaderSlot`, el montaje por slot y
  las reglas de extensión por doctype.
- El feed `/api/ui-extensions` sigue publicando `form.view`, dashboards,
  widgets, páginas y assets; `extensions` deja de tener consumidores de slot.
- La barra superior es el único sistema de acciones de ruta (`useTopBar`), no
  un agregado de slots y acciones locales.
- Una app que necesite una acción de barra la inserta desde JS o declara una
  página propia; el host no ofrece un hueco de extensión.

## Verificación

- `npx tsc --noEmit`, `npm test` (33 archivos, 313 pruebas), `npm run build`.
- `parity-audit` (14 rutas, 631 declaraciones, 46 tokens, 23 hooks),
  `i18n-audit` (2916 claves, 1067 usadas).
- E2E normal (45 capturas) y E2E de fixture (47 capturas): listas/formularios,
  `useTopBar` en todas las rutas, dashboard/widget de código, página, página
  bare, página con parámetro y `form.view`; sin anclas de slot.
- La cabecera y las filas comparten una plantilla de columnas medida (UUID,
  título y valor más ancho); el E2E comprueba `mobile-columns.aligned = true`
  con 9 cabeceras y 9 celdas a la misma coordenada, también en móvil.
- Cero errores de consola y cero excepciones de página en ambos recorridos.
