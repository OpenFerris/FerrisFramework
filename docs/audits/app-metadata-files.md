# Metadata de app en archivos — contrato

**Estado:** diseño aprobado (2026-12-01)
**Sustituye:** declaración de DocTypes/reports/print formats/scripts dentro de
`describe()` y `schema.declare-doctype`.
**Versión del contrato:** `ferris:framework@0.4.0` (dev; puede romper).

---

## 1. Principio

La metadata durable de una app vive en **archivos dentro de su mundo**
(`plugins/<app>/`) y el host la lee, valida y aplica. `describe()` queda para lo
que es código y runtime: capabilities, rutas, métodos, widgets, dashboards,
website, config, locales, dependencias, auth y red.

Reglas:

- La app **no** puede autoaprobarse permisos ni roles; los archivos declaran y
  el operador aprueba. El rol de servicio (`service_roles` en `plugin.toml`)
  sigue esta misma regla: su aprobación vive en `grants.toml` y el boot falla si
  falta alguno. El modelo completo está en
  [`service-identity.md`](service-identity.md).
- Los archivos son la **fuente de verdad**. Reaplicar es idempotente.
- En `fixtures/`, ser fuente de verdad no significa pisar datos vivos: el modo
  por defecto es `create` y sólo `upsert` actualiza una fila existente (§3.2).
- Quitar un archivo **no borra** datos ni DocTypes: sólo deja de gestionarlos.
  El borrado es explícito y auditado (`ferris app prune`, futuro).
- Toda validación ocurre **antes** de cualquier efecto, y un fallo no deja
  metadata a medias.
- Los nombres de DocType de framework son reservados (`ferris-schema`).

## 2. Árbol

La app declara su metadata **en el origen** (junto a `plugin.toml`) y el host
la lee **en el mundo**. Son el mismo árbol en dos momentos:

```
Origen (la app / el paquete)      Mundo (lo que el host lee)
apps/<app>/                       plugins/<app>/
  plugin.toml                       data/ files/ secrets/       (existente)
  <app>.wasm                        customizations/             (existente)
  doctypes/*.json                  → doctypes/*.json
  fixtures/*.json                  → fixtures/*.json
  hooks.json                       → hooks.json
  reports/*.json                   → reports/*.json
  print_formats/*.json             → print_formats/*.json
  server_scripts/*.json            → server_scripts/*.json
  client_scripts/*.json            → client_scripts/*.json
  world/                           (plantilla de paquete)
```

- **Desarrollo**: el mundo de la app es su propio directorio, `apps/<app>/`
  (`[apps] wasm_dir = "apps"`); no hay copia, la app edita y `serve`/`dev` leen
  el mismo árbol.
- **Paquete**: `ferris build` copia el árbol al `world/` de la plantilla, y
  `ferris app install` lo copia desde el paquete al mundo del catálogo
  (`apps/<app>/` y `apps/<app>/world/`, que es lo que un site copia).
- **Site**: `ferris site install-app` copia la plantilla `world/` a
  `sites/<site>/plugins/<app>/`; ese es el mundo que el host lee.
- **Instalación plana** (`[apps] wasm_dir = "plugins"`): el mundo es
  `plugins/<app>/`, al que `ferris app install` copia el árbol del paquete.

Un archivo por registro. El nombre del archivo es informativo; manda el campo
`name` (para DocTypes, `name` del `DoctypeMeta`).

Reaplicar es idempotente y el mundo es la fuente de verdad: una entrada que
desaparece del origen deja de gestionarse, pero no borra la fila ni el DocType.

## 3. Formatos

### 3.1 `doctypes/*.json`

El JSON completo que ya acepta `DoctypeMeta` (incluye `fields`, `permissions`,
`is_submittable`, `is_child_table`, `is_single`, `is_virtual`, `naming_*`,
`indexes`, etc.). Campos mínimos: `name`.

- `is_virtual: true` sigue permitido; el proveedor de datos se expone como ruta
  `virtual-call`/`virtual-field` desde el código.
- Se prohíben nombres reservados y DocTypes de otra app (validación existente).
- Duplicados dentro del bundle: error.

### 3.2 `fixtures/*.json`

Dos formas aceptadas:

```json
[
  { "doctype": "Currency", "name": "EUR", "enabled": 1 },
  { "doctype": "UOM", "name": "Hour" }
]
```

```json
{
  "doctype": "Currency",
  "mode": "upsert",
  "records": [ { "name": "EUR", "enabled": 1 } ]
}
```

- **Modo `create` (por defecto).** El archivo es una semilla: si la fila ya
  existe, no se toca. Reaplicar un bundle nunca pisa datos vivos que el operador
  haya editado. El array plano y un objeto sin `mode` usan este modo.
- **Modo `upsert` (explícito).** Para datos de referencia que deben seguir al
  archivo (monedas, unidades, estados): crea la fila si falta y la reescribe si
  el archivo difiere. Un `mode` distinto de `"create"`/`"upsert"` es error de
  formato con la ruta del archivo.
- `mode` es a nivel de archivo (el objeto `{doctype, records}`); no se admite
  por registro.
- Nunca borra filas.
- `doctype` debe existir (framework o de la app) antes de aplicar.
- Los campos de sistema (`owner`, `creation`, `docstatus`) se ignoran salvo que
  el operador use el modo de importación privilegiado (futuro).
- Orden: el del nombre de archivo (lexicográfico), estable.

### 3.3 `hooks.json`

```json
{
  "doc_events": {
    "Sales Invoice": {
      "validate": ["myapp.invoice.validate"],
      "on_submit": ["server_script:Post Invoice"]
    }
  },
  "scheduler": {
    "daily": ["myapp.tasks.cleanup"],
    "cron:0 3 * * *": ["myapp.tasks.nightly"]
  },
  "patch": {
    "Sales Invoice": ["myapp.invoice.derive"]
  }
}
```

- Claves de evento: las del `HookPoint` de Core (`before_insert`, `validate`,
  `before_save`, `after_save`, `before_submit`, `on_submit`, `before_cancel`,
  `on_cancel`, `on_trash`, `after_delete`, …). Un `DocType` inexistente
  (framework o declarado por la app) y una clave que no es un punto del motor
  son error.
- Un handler es `app.modulo.funcion` (método que la app publica en
  `describe()`) o `server_script:<name>` (fila de `Server Script`).

**Modelo de cableado (host).** El bundle sólo valida la *forma*; resolver los
handlers y registrar los hooks es del host (`ferris-server::app_hooks`), porque
necesita el `MethodRegistry` y el `HookRegistry`, que son del proceso:

1. `app.module.function` → **método publicado por la propia app**. El boot
   (después de publicar el componente y antes de servir tráfico) registra un
   `Hook` etiquetado por `(app, doctype, event, handler)` que invoca el nombre
   con `MethodRegistry::call` — el mismo despachador de `/api/method`. Recibe
   `{event, doctype, name, user, is_new, docstatus, doc, request_id?, context?}`.
   Si el método devuelve error, la escritura falla. El método ve el documento
   en `doc`; **no** reescribe los campos en vuelo (el futuro del hook es
   `'static` y no puede tomar prestado el `DocumentHook` a través de la llamada
   al guest): para transformar campos en la misma escritura se usa un
   `Server Script` (Rhai), el método escribe la fila, o la tabla `patch` de
   abajo. La llamada pasa por la
   política del `MethodRegistry`: una escritura sin usuario ambiente (fuera de
   un request, un job o un script) sólo admite un método `guest`.
   Un nombre que la app no declara es error de carga/instalación con app,
   doctype, evento y handler — nunca un no-op.
2. `server_script:<name>` → **sólo se valida**: la fila existe (en el propio
   bundle o ya almacenada) y se cablea desde su `doctype_event`. El host no
   registra un segundo hook para ella, así que el script no corre dos veces.
3. `scheduler` → sólo admite métodos publicados (nunca `server_script:`). Se
   valida contra el descriptor y cada entrada se escribe como fila de la tabla
   `schedules` con id determinista `(app, handler, cadencia)`
   (`ferris-server::app_schedules`). El liderazgo entre réplicas ya es el del
   scheduler (`scheduler_lease`), que sólo encola; el método se ejecuta en el
   worker como job, con `created_by = app:<name>` y los reintentos/dead-letter
   del sistema de jobs. Quitar una entrada del archivo poda su fila en la
   siguiente pasada; `jobs.schedule` sigue siendo la vía de runtime y no se
   toca.
4. `patch` → **sólo métodos publicados** (nunca `server_script:`: la fila del
   script se cablea en su propio punto y no puede devolver un objeto de campos).
   El host registra un `Hook` en `BeforeValidate` para el `DocType`, con
   prioridad 100, que llama al método con los mismos parámetros de un doc event
   (`event: "patch"`) y espera un objeto JSON `{campo: valor}`. Los pares se
   validan antes de aplicarse: no se admite ningún campo de sistema (`name`,
   `owner`, `docstatus`, `creation`, `modified`, `modified_by`,
   `amended_from`) ni un campo que el `DocType` no declare. Un objeto inválido o
   un método que devuelve error abortan la escritura con error tipado.

**Alcance de `patch`.** Corre en el motor de documentos, así que lo ven el
formulario genérico del Desk, `/api/resource`, el método `/api/data/*` y los
jobs que escriben con el motor: todos comparten la misma secuencia
`BeforeValidate → validación → Validate → BeforeSave`. Los batches
`create_bulk`/`apply` lo ejecutan porque reutilizan `prepare_insert_checked` y
`update_via`. No corre en comandos que no pasan por ese motor (un import SQL
crudo, `rename`, `delete`). El servidor sigue siendo la autoridad: el motor
revalida los campos, la obligatoriedad y los permisos después del parche.

**Idempotencia.** Cada hook se registra con
`replace_global("ferris-app-hooks:<app>:<doctype>:<event>:<handler>", …)`, así
que reiniciar, reinstalar o recargar en desarrollo reemplaza su entrada en vez
de apilar otra copia. Un handler que desaparece de `hooks.json` deja de
instalarse en el siguiente arranque (no se desregistra en caliente).

**Dónde corre.** El registro ocurre en el arranque del servidor (todas las
roles que construyen el router). En `ferris dev`, una recarga en caliente vuelve
a publicar el componente y recablea su `hooks.json` contra el registro vivo del
router. `ferris app install`, `ferris site install-app`
y `ferris migrate` cargan cada componente con `plugin_boot::load`, que valida
los handlers de método contra el `describe()` recién publicado; los
`server_script:` se validan al aplicar el bundle, antes del primer efecto. Sin
el host WASM (`--no-default-features`) no hay descriptor: `migrate` sigue
validando forma, DocType y `server_script:`, y el chequeo de métodos ocurre al
arrancar con componentes.

### 3.4 `plugin.toml` y `grants.toml`

`plugin.toml` declara la petición de identidad de servicio en una lista plana
(`service_roles`); `grants.toml` declara la aprobación del operador con el mismo
nombre. No forman parte del bundle de metadata (`doctypes/`, `fixtures/`,
`hooks.json`), pero viajan con la plantilla `world/` porque el boot los lee en el
mundo de la instancia. Ver [`service-identity.md`](service-identity.md).

### 3.5 `reports|print_formats|server_scripts|client_scripts/*.json`

Una fila del DocType homónimo, con los campos que ya define Core/Framework.
`name` obligatorio; el resto, igual que la API. Se aplican como upsert.

## 4. Aplicación

Orden fijo por app:

1. `doctypes/*.json` — registrar metadata y crear tablas.
2. `customizations/*.json` — Custom Field / Property Setter.
3. `fixtures/*.json` — filas de referencia.
4. `reports/`, `print_formats/`, `server_scripts/`, `client_scripts/`.
5. `hooks.json` — validar sus referencias y sincronizar la tabla `schedules`
   (upsert + poda); el boot registra los doc events de método.
6. `locales/*.toml`.

Se ejecuta en `app install`, `site install-app` y `ferris migrate`; `serve`
valida al arrancar y falla si el bundle es inválido. Reaplicar es idempotente.

**Atomicidad:** primero se parsea y valida el bundle completo (incluido que los
`doctype` de fixtures/hooks/scripts existan tras el paso 1). Sólo entonces se
aplica. Si un paso falla, se aborta la app y se reporta el archivo y el campo.

## 5. Impacto en WIT 0.4.0

- Se elimina la interfaz `schema` y `Capability::Schema`.
- Se elimina la variante `doctype(doctype)` de `declaration` y el uso de
  `descriptor-data.doctype` como declaración. Los tipos de `descriptor-data`
  que usa la UI (`doc-view`) permanecen.
- `describe()` conserva: capabilities, route, theme, folder, workspace, method,
  form-view, widget, dashboard, website, config, locale, asset, subscription,
  auth-mode, http-policy, tls-client, tls-server, requires-app.
- El scaffold `ferris new` deja de generar DocTypes en código y genera
  `plugins/<app>/doctypes/<name>.json` + `fixtures/`, `hooks.json` vacíos.
- `wit_version` sigue en 0.4.0 (dev). Sin alias legacy.

## 6. Compatibilidad y migración

- No hay migración de apps 0.4.0 anteriores: el contrato es dev y se corta
  limpio. Un descriptor que aún declare `doctype` falla con error tipado que
  nombra la app y la variante retirada.
- Los DocTypes ya registrados en una base existente se conservan; los archivos
  los reafirman.
- `App Version` (release) y `tab_version` (historial de documento) son
  superficies distintas; el nombre `Version` queda reservado.

## 7. Aceptación

- Una app con `doctypes/`, `fixtures/`, `hooks.json`, `reports/` y scripts
  instala y migra de forma idempotente.
- Un JSON inválido, un duplicado, un DocType reservado o un
  `server_script:` inexistente aborta **antes** de aplicar nada; un handler de
  método que la app no declara aborta la carga del componente, que no se
  publica.
- Un descriptor con `doctype`/`schema` se rechaza con error claro.
- `ferris new` genera el árbol de archivos y el proyecto compila a wasm.
- Los tests de host, CLI y fixtures pasan; la suite sigue en paralelo.
