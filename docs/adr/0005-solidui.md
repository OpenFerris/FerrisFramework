# ADR 0005 — Solid UI como capa de componentes

- Estado: aceptado
- Fecha: 2026-11-27
- Relacionado: ADR 0003, ADR 0004

## Contexto

El Desk de producto ya corre sobre SolidJS 2 (ADR 0004) y conserva una capa
propia de primitivas en `ferris-desk-web/src/components/ui`. Esas primitivas
reproducían el catálogo `.ferris-*` del Desk Leptos, pero mantenerlas a mano
duplica el trabajo de una biblioteca de componentes y deja al producto fuera
del ecosistema shadcn.

Solid UI 1.0 publica componentes *copy-and-own* para Solid 2, Tailwind CSS 4.3
y TypeScript, con el mismo modelo que shadcn/ui: el código se copia al
proyecto y se posee. Su CLI (`solidui-cli`) verifica las versiones, escribe el
tema y el helper `cn`, y añade componentes con sus dependencias.

## Decisión

1. **CLI y versión.** `solidui-cli@1.0.0` con `init --alias @` y el preset
   **Vega** (`bIkeymG`). El tema generado es `src/styles/solid-ui.css`; se
   importa **después** de `tokens.css` para que los valores Vega sean los
   efectivos. El catálogo `.ferris-*` sigue existiendo para la geometría y las
   superficies que no son primitivas (tabla virtual, rail, tarjetas, etc.),
   leyendo los mismos nombres de token.
2. **Componentes directos.** Las primitivas viven en
   `src/components/ui` tal como las escribe el CLI: `button`, `badge`, `input`,
   `textarea`, `native-select`, `checkbox`, `switch`, `field`, `label`,
   `dialog`, `sheet`, `dropdown-menu`, `popover`, `tabs`, `table`, `empty`,
   `skeleton`, `command`, `combobox`, `card`, `alert`, `progress`, `spinner`,
   `kbd`, `avatar`, `breadcrumb`, `toast`, entre otras.
3. **Extensiones reutilizables.** Donde el Desk necesita una API estable que el
   registry no publica, se extiende el componente en el mismo archivo, no se
   envuelve el componente antiguo:
   - `Dialog`/`Sheet` conservan la API `open`/`title`/`footer`/`onClose`
     mediante `AppDialog` y `AppSheet`, construidos sobre las partes de Solid
     UI (foco, Escape, backdrop y animación siguen siendo del SDK).
   - `Table` conserva `virtual`, `selected`, `columns` y `TableViewport`: la
     lista virtual necesita filas absolutas y roles ARIA, que una `<table>`
     nativa no puede posicionar.
   - `Checkbox` normaliza el tercer estado del SDK a booleano; `Textarea`
     añade `code`; `Button` y `Badge` añaden las variantes del Desk
     (`accent`, `warning`, `success`, `info`, `muted`, `bordered`) y sus
     tamaños.
   - `FormField` y los campos de ajustes/dashboard usan `Field`,
     `FieldLabel`, `FieldDescription` y `FieldError` de Solid UI.
   - El rail usa `SidebarProvider`/`Sidebar` (15rem expandido, 4rem en iconos),
     `SidebarMenu`/`SidebarMenuButton` para el árbol y `SidebarRail`/`SidebarTrigger`
     para plegar; en modo icono los grupos se aplanan a sus hojas para que
     ningún enlace quede sin botón. El conmutador de workspace y el menú de
     cuenta usan `DropdownMenu` con submenús.
   - El chrome usa `Breadcrumb` para la ruta, `SidebarTrigger` para el rail,
     `Kbd` para el atajo y `Button`/`DropdownMenu` para búsqueda, campana y
     acciones. El escritorio usa `Card` para tiles y carpetas, `DropdownMenu`
     para organizar y `AppDialog`/`Field` para sus formularios.
   - `DocPicker` se reconstruyó sobre `Combobox` (single/multi, chips, búsqueda
     remota con debounce y guarda de respuestas antiguas).
4. **Tema.** Se adopta Vega (tipografía Inter, radios y superficies del preset).
   Desde ADR 0010 los valores de los tokens built-in son los de Ferris Foundry
   (papel, tinta y cobre; rail oscuro), no los de Vega, aunque se conservan las
   primitivas y la API. Esto sustituye el objetivo de paridad **pixel a pixel**
   con el Desk Leptos;
   la paridad estructural y de comportamiento se mantiene y se mide con
   `parity-audit.mjs`. La geometría de la lista sigue siendo
   `257,170 1166×713` (cabecera 40, fila 39).

## Consecuencias

- Dependencias nuevas: `@ui-sdk/core`, `@ui-sdk/solid`, `tailwind-merge`,
  `tw-animate-css`, `@fontsource-variable/inter`; `components.json` y
  `src/lib/utils.ts` (`cn`) son parte del proyecto.
- El aspecto cambia: colores, radios, tipografía y alturas son los de Vega. No
  se debe afirmar paridad visual exacta con el Desk Leptos.
- Los componentes son código propio: se pueden editar y el CLI no los
  sobrescribe sin `--overwrite`.
- Las primitivas antiguas desaparecen; `src/lib/solid-compat.ts` y
  `callHandler` se conservan solo mientras alguna extensión los use.

## Verificación

`npm run typecheck`, `npm test` (265), `npm run build`, `parity-audit`,
`i18n-audit` y el E2E de Chromium contra el binario que sirve `dist/`:
login, alta 201, CSRF 403, guardado, borrado 204, nueve pantallas sin alertas
y cero errores de consola.

La pasada profunda del 2026-11-27 amplió ese E2E a 33 capturas por pantalla e
interacción: los seis overlays del Desk (filtros, columnas, paleta, panel de
notificaciones, selector de espacio y menú de cuenta), el diálogo de tema en
claro y oscuro, el rail colapsado, el DocPicker y Assign del formulario, el
editor de layouts, la vista móvil de 390 px con el rail abierto y el login. Se corrigieron el
arranque del catálogo antes de pintar `/login` (ya no se ven claves crudas), el
contraste de los esqueletos sobre `bg-muted`, la etiqueta del menú de cuenta,
el desbordamiento del documento al abrir menús junto al borde inferior y la
alineación de los controles del informe. Estado final: 265 pruebas, cero
errores de consola y cero excepciones de página. La contención de SQLite del
banco de pruebas sigue provocando `500 database is locked` esporádicos ajenos
al Desk; las pantallas de datos se verificaron con la API en reposo.
