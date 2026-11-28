# ADR 0006 — Lucide, movimiento y escritorio Frappe

- Estado: aceptado
- Fecha: 2026-11-27
- Relacionado: ADR 0003 (paridad), ADR 0004 (Solid 2), ADR 0005 (Solid UI)

## Contexto

El Desk Solid resolvía los iconos con tres tablas de paths dibujadas a mano
(`app/icons.tsx`, `components/list/icons.tsx`, `components/form/FormIcon.tsx`).
La metadata declara nombres Lucide (`Users`, `FileText`, `bar-chart-3`,
`panel-left`), así que cualquier nombre fuera de esas tablas caía en un punto y
la misma entidad podía verse distinta en el rail, la lista y el formulario.

Tampoco había una capa de movimiento: el rail cambiaba de 240 a 64 px de golpe,
las rutas aparecían sin transición y los skeletons solo pulsaban. El escritorio
seguía siendo una rejilla de tarjetas con borde, lejos de la rejilla de iconos
de Frappe Desk.

## Decisión

### 1. Un solo resolver Lucide

- Dependencia `lucide` (IconNode de web, sin peer de Solid) y render con
  `Dynamic` de `@solidjs/web`.
- `src/app/icons.tsx` es la única fuente: `Icon`, `ListIcon` y `FormIcon`
  conservan su API y delegan aquí.
- Mapa curado de nombres usados por el repo y por Frappe/Core, más alias
  semánticos (`home`→`House`, `grid`→`LayoutGrid`, `report`→`FileChartColumn`,
  `tree`→`FolderTree`, `gantt`→`ChartGantt`, `kanban`→`Kanban`).
- Cualquier nombre desconocido o vacío cae en `Circle`, nunca en un SVG vacío.
- El SVG expone `data-lucide` y `data-icon-name`; **no** `data-icon`, que ya es
  la clave de drag/drop de los tiles del escritorio.
- Trazo 1,75, `currentColor`, 16 px por defecto; el color sigue viniendo del
  token del contenedor.

### 2. Capa de movimiento

- Tokens en `app.css`: `--motion-fast` 120 ms, `--motion-base` 160 ms,
  `--motion-slow` 220 ms, `--motion-shimmer` 1,8 s y dos curvas ease-out.
- Entrada de ruta: 160 ms, opacidad + 4 px, con un wrapper keyed por
  `location.pathname` (nunca por `search`, para no remontar formularios).
- Rail: gap y contenedor a 160 ms; etiquetas a 120 ms; geometría 240 ↔ 64 px
  intacta.
- Microinteracciones: botones, tabs, migas, filas y menús a 120 ms; las
  tarjetas del escritorio se elevan 1 px como máximo.
- Buscador global y panel de notificaciones: entrada de 160 ms (transform +
  opacidad); el panel nunca anima `left`, que depende del rail.
- Skeletons: un barrido de 1,8 s con el token de primer plano, en lugar de
  `animate-pulse`.
- `prefers-reduced-motion: reduce` desactiva entrada de ruta, rail, shimmer,
  elevación y travel; el color cambia al instante. No se usa un `*` global que
  rompa los diálogos.

### 3. Escritorio estilo Frappe

- Rejilla de 3/4/6 columnas, icono cuadrado de 56/64 px y caption debajo, sin
  tarjeta ni borde en reposo.
- La caption forma parte del botón: clic, doble clic, Enter y Espacio abren
  igual. El botón conserva `data-workspace`/`data-folder` y el `li` conserva
  `data-icon`, drag/drop, `aria-current`, el seam y el modo edición.
- Los controles de organización (mover, ocultar, mover a carpeta, renombrar,
  borrar) aparecen en un pill superpuesto solo en modo edición.
- Los iconos de carpeta usan ya su glifo Lucide real (`Boxes`, `Briefcase`,
  `Building2`, `Truck`, `Receipt`, `Users`, `Wrench`), no todos `folder`.

### 4. Accesibilidad

- `aria-current="page"` en el enlace activo del rail y sus subenlaces.
- Foco visible en el tile completo (icono + caption), no solo en el cuadrado.
- El chevron de grupo usa `motion-safe:transition-transform`.
- Ninguna información depende solo del color ni del movimiento.

## Consecuencias

- Nueva dependencia `lucide`; el chunk principal ronda 167 kB (47 kB gzip) con
  el mapa curado. Importar el catálogo completo multiplicaría el bundle, así
  que un nombre nuevo de metadata debe añadirse al mapa (o cae en `Circle`).
- `@starting-style` requiere un navegador moderno; sin soporte la interfaz
  aparece instantánea, nunca rota.
- La entrada de ruta crea un bloque contenedor de 160 ms para `position: fixed`
  descendientes; los overlays portaled no se ven afectados.
- No se busca paridad pixel a pixel: se mantiene la paridad estructural y de
  comportamiento de ADR 0003/0005, con la estética de densidad de Frappe Desk.
- El wrapper de ruta debe seguir keyed solo por pathname.

## Verificación

- `npm run typecheck`, `npm test` (32 archivos, 309 pruebas) y `npm run build`.
- `parity-audit`: 14 rutas, 631 declaraciones, 46 tokens, 23 hooks `ferris-*`.
- `i18n-audit`: 2852 claves idénticas en en/es; 1019 claves usadas presentes.
- E2E de Chromium contra el binario que sirve `dist/`:
  - 36 capturas; login, alta 201, CSRF 403, rail 240→64→240, diálogo,
    guardado, borrado 204.
  - 9 overlays (filtros, columnas, paleta, notificaciones, espacios, cuenta,
    tema, DocPicker, Assign) abiertos y vistos.
  - 69 iconos Lucide en la lista (20 nombres distintos), 0 SVG vacíos y
    0 fallbacks `Circle`.
  - Movimiento normal medido: ruta 0,16 s, rail 0,16 s, fila 0,12 s;
    con `prefers-reduced-motion: reduce`: 0 s y 0 animaciones.
  - Navegación SPA real: mismo `performance.timeOrigin` y `Notification Log`
    montado (ruta con espacio, `Notification%20Log`).
  - Cero errores de consola y cero excepciones de página.
  - El banco SQLite puede devolver `database is locked` en escrituras
    concurrentes; la UI reintenta y el E2E no registra error de consola. Es una
    limitación del banco de pruebas, no del Desk (producción usa PostgreSQL).
