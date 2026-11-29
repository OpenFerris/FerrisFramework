# ADR 0011 — Workspace pages como documentos

- Estado: aceptado
- Fecha: 2026-11-29
- Relacionado: ADR 0002, ADR 0003, ADR 0009, ADR 0010

## Contexto

El `Workspace` DocType existía desde el principio, pero el Desk solo lo usaba
para pintar el sidebar. El escritorio abría doctypes y dashboards; no había una
página por workspace. Frappe sí tiene esa superficie: el workspace es una
página con shortcuts, tarjetas de links, charts, number cards y quick lists, y
el usuario espera abrirla desde el rail o desde el escritorio.

La primera tentación era declarar esos bloques en TypeScript y pintarlos con
datos de ejemplo. Eso habría creado dos fuentes de verdad (la fila `Workspace`
y la UI), habría dejado el contenido fuera de permisos/versiones y habría
convertido cualquier chart en una serie inventada.

## Decisión

**La página es un documento.** El `Workspace` guarda flags, roles y sus seis
tablas hijas; el Desk recibe una proyección y pinta lo que declara cada fila.

### Contrato

- `FerrisCore/ferris-schema/src/contract/desk.rs` define `DeskModule`,
  `WorkspaceBlock` y `WorkspaceBlocks`. `DeskModule` conserva los campos del
  sidebar (`items`) y añade `standard`, `public`, `for_user`, `sequence_id`,
  `hidden`, `kind`, `parent_page`, `roles` y `blocks`. Los campos nuevos llevan
  `#[serde(default)]`: un cliente o un `/api/modules` antiguo sigue
  deserializando.
- Las tablas hijas se proyectan por separado: `links`, `shortcuts`, `charts`,
  `number_cards`, `quick_lists` y `custom_blocks`. Se mantienen como listas
  distintas porque tienen columnas distintas y el cliente puede ignorar las que
  no conoce.
- El `content` del `Workspace` es **derivado y auxiliar**, no la vía de edición.
  Las columnas y las filas hijas son la fuente;
  `FerrisCore/ferris-api/src/workspace_store.rs::prepare_write` reconstruye
  `content` en cada escritura y solo conserva del valor anterior las
  tres cosas que las columnas de Frappe no expresan: la carpeta del grid, el
  `open_in_new_tab` de un shortcut URL y el orden declarado de los items. Editar
  `content` a mano no es la vía para cambiar la página: el editor son las
  columnas.
- El seed de arranque escribe cada workspace declarado por una app/host en
  `tabWorkspace` y guarda una huella en `tabWorkspaceSeed`. Un reinicio solo
  refresca una fila que sigue coincidiendo con la huella anterior; una edición
  del operador se conserva.

### Endpoints y permisos

`FerrisCore/ferris-api/src/workspace_pages.rs` monta, dentro de `require_auth` y
del gate CSRF para escrituras:

| Método | Ruta | Contrato |
|---|---|---|
| `GET` | `/api/workspaces` | todas las páginas que el llamante puede ver, **incluidas las ocultas**, para que Manage Workspaces pueda restaurarlas |
| `GET` | `/api/workspace/{name}` | una página con flags y bloques |
| `PUT` | `/api/workspace/{name}` | guardado parcial; el motor fusiona, valida y versiona, y `prepare_write` regenera `content` |
| `DELETE` | `/api/workspace/{name}` | solo páginas no `standard`; el store las rechaza antes del motor |
| `POST` | `/api/workspace/{name}/reset` | reaplica la declaración de la app en la misma fila (no borra y recrea) |

- La visibilidad se decide con
  `FerrisCore/ferris-api/src/workspace_store.rs::visible_to`: un
  `System Manager`/`Administrator` ve todo; si hay `for_user`, solo esa cuenta;
  si hay roles (`Has Role`), cualquiera de ellos; si es `public` o `standard`,
  cualquier sesión; en el resto, el `owner`.
- Una página privada de otra persona responde **404, no 403**. La existencia de
  un workspace privado también es información.
- Toda escritura pasa por `DocStore`, así que el permiso `Write`/`Delete`, la
  validación y el historial de versiones son la única política. La UI no
  autoriza nada: solo decide qué botones ofrecer.
- `PUT` normaliza la forma de lectura (`blocks`, `kind`, `hidden`, `roles`) a
  columnas del DocType, de modo que un round-trip de la página no falla por
  campos derivados. La URL manda el nombre; el cuerpo no puede renombrar la
  fila.

### UI del Desk

- `ferris-desk-web/src/pages/WorkspacePage.tsx` sirve `/workspace/:name`. Publica
  título, badge y acciones Edit/Manage/Reset en la única barra superior
  (`useTopBar`), sin una segunda fila de acciones.
- `components/workspace/*` pinta cada bloque de forma independiente:
  - `LinkBlocks`: shortcuts como tiles y links agrupados por su `Card Break`.
  - `ChartBlocks`: lee `Dashboard Chart`/`Number Card` y llama a
    `POST /api/resource/{doctype}/aggregate`; un chart pinta la suma de su
    `value_field` o el conteo de su filtro, y un number card su operación
    declarada (suma, media, mínimo, máximo o conteo). Es **un** agregado real:
    no hay group-by ni serie inventada.
  - `DataBlocks`: quick lists con una lectura acotada del endpoint de lista y
    custom HTML saneado (sin scripts, estilos, frames ni handlers).
  - Un bloque sin configuración, o cuyo documento destino no existe, se declara
    con un enlace a donde se edita. No se rellena con datos falsos.
- **Manage Workspaces** (Ajustes → Workspaces,
  `components/settings/WorkspacesSection.tsx`) es una lista de gestión, no un
  segundo editor: enlaza cada fila al formulario genérico de `Workspace`, ofrece
  reset solo a las `standard` y borrado solo a las que no lo son; el servidor
  decide igualmente. Respeta ADR 0009.
- **Sidebar compartida**: la sección «More in <module>» (`lib/sidebar-shared.ts`)
  agrupa los workspaces hermanos del módulo activo, en el orden declarado. No es
  un dock de módulos ni una segunda navegación. La personalización por usuario
  sigue siendo un overlay en `User.sidebar_preferences`; nunca reescribe la
  definición compartida.

### Lo que no se hizo

- **Dock v16 / apps screen**: el rail y el workspace switcher siguen siendo la
  navegación. No hay un dock de módulos al estilo Frappe v16.
- **Editor visual de páginas**: los bloques se editan en el formulario genérico
  del `Workspace` (tablas hijas y campos), no con drag-and-drop ni un canvas.
- **Series de chart**: un chart de workspace muestra un agregado, no una serie
  temporal; el endpoint de agregado no tiene group-by.
- **My Space**: no hay una página personal por usuario separada de las páginas
  `for_user` que se crean como documentos.
- **Roles UI dedicada**: los roles se editan en la tabla `Has Role` del
  formulario; no hay una pantalla de visibilidad aparte.

## Consecuencias

- Una sola fuente de verdad por página; los permisos, hooks, versiones y el
  historial se aplican también a los workspaces.
- El seed puede refrescar una declaración sin pisar una edición: la huella vive
  fuera del documento público.
- Un `content` editado a mano no sustituye a las columnas: la siguiente
  escritura lo regenera. Solo se conservan a propósito la carpeta del grid, el
  `open_in_new_tab` y el orden de los items.
- Borrar una página `standard` está prohibido; `reset` es el camino de vuelta.
  Una página oculta sigue siendo direccionable por nombre, pero no aparece en el
  feed.
- Un chart sin `Dashboard Chart`/`Number Card` no muestra una gráfica vacía: se
  declara y enlaza a la fila que falta.
- Sin dock ni editor visual, la paridad con Frappe es funcional, no de
  interacción; el gap queda en `docs/frappe-parity.md`.

## Verificación

El contrato HTTP está cubierto en
`FerrisCore/ferris-api/src/router/tests/workspaces.rs`: listar/leer/guardar/
borrar, regeneración de `content` desde el recurso genérico, rechazo de borrado
de una página `standard`, reset que restaura la declaración y una página privada
que no se sirve a otra cuenta.

En el Desk, `WorkspacePage.test.tsx`, `lib/workspaces.test.ts`,
`lib/sidebar-shared.test.ts` y `components/settings/workspaces-model.test.ts`
cubren el parseo defensivo, las rutas `/workspace/{name}`, el agrupado de la
sección compartida y las reglas de reset/borrado/visibilidad de la lista.

Esta ADR es documentación: no se ejecutó build ni tests en este cambio. Las
rutas y los símbolos citados se verificaron leyendo el servidor y el cliente.
