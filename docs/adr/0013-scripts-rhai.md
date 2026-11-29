# ADR 0013 — Scripts Rhai en servidor y Client Script en el Desk

- Estado: aceptado
- Fecha: 2026-11-29
- Relacionado: ADR 0002, ADR 0007, ADR 0012, ADR 0014

## Contexto

Frappe ofrece `Server Script` en Python, `Client Script` en JavaScript,
`Script Report` en Python y `Custom Report` en JavaScript. Ferris es Rust y no
tiene ni quiere un intérprete de Python embebido: el servidor no abre ficheros,
no instala dependencias de usuario ni ejecuta código arbitrario. La CSP del Desk
tampoco permite `unsafe-eval`, y `/api/method` es un registro de handlers Rust,
no un despachador dinámico.

A la vez, un administrador necesita tres cosas que el producto no puede
inventar con Rust compilado:

- reaccionar a los eventos de un documento sin recompilar el servidor;
- publicar una operación pequeña como método de la API;
- escribir un informe que combine una consulta y una proyección propia.

La decisión es separar los dos lados del contrato: **Rhai en el servidor,
JavaScript solo en el navegador**. Rhai es un lenguaje embebido, síncrono y
determinista, con presupuestos que el host controla; un motor de JavaScript o
Python en el servidor añadiría un runtime, un paquete de dependencias y una
superficie de aislamiento mucho mayor para el mismo caso de uso.

## Decisión

### `Server Script` es Rhai

`Server Script` declara `script_type`, `event_type`, `reference_doctype`,
`script_name`, `enabled` y el campo `script` con opciones `Rhai`. El catálogo
vive en `ferris-server/src/router/scripts/` y se apoya en `ferris-script`.

| `script_type` | Qué hace | Dónde se ejecuta |
|---|---|---|
| `DocType Event` | Muta el documento en un punto de su ciclo de vida | Hooks del motor, antes/después de la escritura |
| `API` | Recibe `params`, devuelve un valor JSON | `/api/method/script.<script_name>` |

#### Eventos y puntos del motor

| `event_type` | `HookPoint` | Nota |
|---|---|---|
| `Before Insert` | `BeforeInsert` | Alta, antes de validar/escribir |
| `After Insert` | `AfterInsert` | Alta ya escrita |
| `Before Save` | `BeforeSave` | Edición; también se instala en `BeforeInsert` |
| `After Save` | `AfterSave` | Edición; también se instala en `AfterInsert` |
| `Before Submit` | `BeforeSubmit` | Antes del submit |
| `After Submit` | `OnSubmit` | El motor no tiene un `AfterSubmit` separado |
| `Before Cancel` | `BeforeCancel` | Antes de cancelar |
| `After Cancel` | `OnCancel` | Cancelación aplicada |
| `Before Delete` | `BeforeDelete` | Antes del borrado |
| `After Delete` | `OnTrash` | El motor llama `OnTrash` tras borrar |

Frappe trata `Before Save`/`After Save` como el envoltorio de **toda** escritura,
incluida la creación. Este motor emite puntos de inserción distintos y no emite
`BeforeSave`/`AfterSave` en un alta, así que el mismo script se instala además en
`BeforeInsert`/`AfterInsert`. No corre dos veces en la misma escritura: son
puntos distintos del mismo alta.

Los hooks se registran para cada `DocType` registrado y cada punto, con una
etiqueta idempotente (`ferris-server-script`), se reinstalan al recargar el
catálogo y leen la instantánea en cada evento. Varias filas del mismo
`reference_doctype`/`event_type` corren en orden de `name`; la siguiente ve los
campos que cambió la anterior. Un error detiene la escritura: `abort(...)` y un
resultado inválido son un `400`, no un fallo silencioso.

#### Catálogo y recarga

- Solo se cargan filas `enabled`, con `script` no vacío.
- La lectura usa contexto de sistema (`allow_anonymous`, `suppress_events`):
  el catálogo no puede depender del usuario que disparó el evento.
- Guardar o borrar una fila `Server Script` recarga el catálogo con un hook de
  prioridad alta. La recarga es best-effort: un fallo de base deja la
  instantánea anterior y no tumba el guardado.
- El catálogo tiene un tope de 1 000 filas. Una fila inválida heredada se omite
  con un `warn`; no se lleva por delante al resto del catálogo.
- La autoría está limitada a `System Manager` por el permiso del `DocType`.

#### Scripts `API`

Una fila `API` se declara en `MethodRegistry` como `script.<script_name>` y su
handler corre el Rhai en `spawn_blocking`. El script recibe `params` (el objeto
de la petición) y devuelve el valor de su última expresión. No recibe documento,
base de datos ni usuario; la autorización, CSRF y límites de `/api/method` son
los del host. El owner del método es `server-script:<documento>`, lo que permite
distinguir el origen en el catálogo de métodos.

### `Client Script` es JavaScript del navegador

`Client Script` declara `dt`, `enabled` y `script` (opciones `JS`). El servidor
**no lo ejecuta**: `GET /api/scripts/client/{doctype}` (autenticado) devuelve
`{ "scripts": [{ "name", "script" }] }` con las filas enabled de ese `DocType`.

`FormPage` lo carga una vez por apertura, después de `form_open`, los efectos y
el prefill de `?field=value`. La fuente se envuelve como
`export default async function (ferris) { … }` y se importa como **módulo blob**
con `import()`; la URL se revoca en `finally`. No se usa `eval` ni
`new Function`. La CSP admite `blob:` justo para este caso y sigue sin
`unsafe-eval`. Un script que falla se registra con su nombre y se salta: el
documento sigue siendo usable. Si la ruta cambia durante la carga o la
ejecución, el host marca la carga como obsoleta y no escribe en el formulario
siguiente.

La API `ferris` es el mínimo estable:

| Miembro | Qué hace | Límite |
|---|---|---|
| `doc` | Instantánea de solo lectura del documento almacenado | No se muta directamente |
| `get_value(field)` | Texto del campo, o el flag de un `Check` | Campo inexistente devuelve vacío |
| `set_value(field, value)` | Escribe por los comandos del core (`SetField`/`SetCheck`) | Campo desconocido avisa y no escribe |
| `refresh()` | Relee el documento con la recarga del formulario | Respeta la obsolescencia de la ruta |
| `call(method, params)` | `POST /api/method/{method}` | Devuelve `null` si falla |
| `notify(level, message)` | Toast del Desk | Niveles `info`/`success`/`warning`/`error` |
| `log(message)` | Log del navegador etiquetado con el script | Solo consola |

No hay eventos por campo ni por ciclo de vida en `Client Script`: se ejecuta una
vez al abrir. Un comportamiento que necesite Before/After Save pertenece a
`Server Script`; una operación reutilizable, a un método de app WASM. Un
`Client Script` no es un sandbox: es código del sitio en la sesión del usuario,
y el navegador no puede impedir que use `fetch` directamente. La API `ferris` es
la vía soportada y la única que mantiene las escrituras dentro del reducer del
formulario.

### `Script Report` combina Rhai y SQL de solo lectura

Un `Report` con `report_type = "Script Report"` lleva su fuente en `script` y su
`ref_doctype` sigue siendo obligatorio. `ferris-report/src/script.rs` lo ejecuta
en `spawn_blocking` porque Rhai es síncrono; la consulta se resuelve por el
seam `ScriptSql`.

- El script recibe `params` (los filtros) y puede llamar `query(sql)`.
- `query(sql)` construye un `QueryReport` sintético con el `ref_doctype` del
  informe y pasa por `ReportEngine::run`: una sola sentencia `SELECT`/`WITH`,
  validación de solo lectura, tope de filas, deadline y permiso `Report` sobre
  el `DocType` de origen. El script no cambia el `ref_doctype` que autoriza la
  lectura ni abre otra conexión; como en Query Report, el lexer de solo lectura
  no es un sandbox por tabla.
- Cada fila llega como mapa por nombre de columna; `query` devuelve un array de
  mapas.
- El script devuelve `#{ columns: [...], rows: [...] }` o un array de filas. Una
  columna puede ser un nombre o `#{ fieldname, label, fieldtype }`.
- `GET /api/report/{name}` no publica ni `query` ni `script`; para un Script
  Report declara `filters: []` porque no tiene `:placeholders`.
- La ejecución y la exportación reutilizan el runner y `export_rows` del report
  engine. El script nunca sale del servidor.

### Validación al guardar

`ferris-server/src/router/scripts/hook.rs` valida la sintaxis con el mismo
parser y la misma lista de símbolos prohibidos que la ejecución, en
`BeforeInsert` y `BeforeSave` de `Server Script` y `Report`. Un error de sintaxis
es un `400` en el guardado, no un fallo en la siguiente escritura o informe. Un
`Report` solo se valida cuando declara `Script Report`; una fila deshabilitada
no se valida. Un script vacío es un campo requerido. Los nombres de función no
resueltos siguen siendo errores de ejecución: el parser no los puede demostrar.

## Sandbox, límites y permisos

Cada ejecución crea un `rhai::Engine` nuevo. El sandbox no registra imports,
resolución de módulos, ficheros, proceso ni red; deshabilita `eval`, `import`,
`export`, `Fn`, `call`, `curry`, `this`, `is_def_fn` e `is_def_var`, y sustituye
`sleep` por un rechazo.

| Límite | Valor | Qué evita |
|---|---:|---|
| Fuente | 256 KiB | Un script enorme en la fila |
| Operaciones | 1 000 000 | Bucles infinitos baratos |
| Profundidad de llamada | 32 | Recursión desbordante |
| Profundidad de expresión | 64 | Árboles patológicos |
| Cadena | 1 MiB | `"x" * 100000000` |
| Array | 100 000 | Acumuladores sin fin |
| Mapa | 10 000 | Mapas sin fin |
| Reloj de pared | 2 s | Bucles lentos en agregado |
| Logs por ejecución | 1 000 | Un `log` en bucle |

La fuente se compila y ejecuta con esos presupuestos; un timeout o un límite se
mapea a `Error::Validation` (`400`), mientras un fallo del driver SQL se queda
como error de base de datos. Un `abort(message)` también es un `400`.

Permisos y frontera de confianza:

- Crear o editar `Server Script`/`Client Script` exige `System Manager`.
- Un `Server Script` de evento muta el documento que el motor le entrega, con la
  autoridad del hook; no recibe un usuario ni comprueba permisos de campo. Por
  eso la autoría es de administrador y el script no puede leer nada que no esté
  en ese documento.
- Una fila `API` pasa por el pipeline normal de `/api/method`; el script en sí
  no añade autorización.
- Un `Script Report` corre con la identidad del llamante: el `Report` sobre el
  `ref_doctype` se comprueba antes y `query(sql)` usa el mismo read guard.
- Un `Client Script` corre con la sesión del usuario; sus llamadas a
  `/api/resource` o `/api/method` se autorizan como cualquier petición.

## Por qué no hay Python ni JavaScript de servidor

- **Python**: exigiría un intérprete embebido, un entorno de paquetes, una
  política de imports y un aislamiento de procesos que el producto no tiene.
  Además, un script Python podría leer el sistema de ficheros o abrir sockets
  salvo que se construyera un sandbox específico, con su propio coste de
  auditoría.
- **JavaScript de servidor**: un motor V8/QuickJS es un runtime grande y
  asíncrono, con dependencias nativas y una superficie de escape mucho mayor.
  El Desk ya ejecuta JavaScript en el navegador, donde la CSP y el mismo-origen
  acotan lo que puede hacer; duplicarlo en el servidor no añade una capacidad
  que Rhai no cubra.
- **Rhai**: se embebe en el binario, es síncrono, no tiene I/O por defecto y sus
  presupuestos son parte de la API del motor. Para este producto el intercambio
  es correcto: un lenguaje pequeño y determinista en lugar de un runtime
  general.

`Custom Report` sigue declarado no ejecutable: no hay evaluador de
JavaScript/Python y no se va a añadir uno por esta vía. Un informe dinámico se
escribe como Script Report Rhai o como método de una app WASM.

## Lo que no se hizo

- JavaScript o Python en el servidor, `eval` y módulos importables.
- Scripts programados, en cola, con HTTP, ficheros o acceso directo a la base.
- Un editor visual de scripts o un historial propio: el formulario genérico y
  `Version` son la superficie.
- Eventos de `Client Script` por campo; se ejecuta una vez al abrir el
  formulario.
- Un runner de `Custom Report`.
- Traducción automática de scripts Python/JS existentes: un `Server Script`
  heredado con sintaxis que no es Rhai se omite con aviso; hay que reescribirlo.

## Consecuencias

- Un administrador puede añadir comportamiento de documento, métodos y
  informes sin recompilar ni abrir un intérprete general.
- El servidor mantiene una única frontera de ejecución: Rhai con presupuestos,
  sin I/O. La autoría sigue siendo de `System Manager`.
- `Client Script` cubre la personalización de formulario en el navegador; su
  contrato es pequeño a propósito y puede crecer sin atar la UI a un script
  concreto.
- Un script defectuoso falla en el guardado o en la petición que lo ejecuta,
  no en un worker silencioso; una fila heredada inválida se salta y se registra.
- Los `Server Script` con Python/JS de una instalación anterior no se ejecutan:
  el campo ahora declara `Rhai` y la fila se rechaza al guardar o se omite al
  cargar.

## Verificación

Esta ADR es documentación: no se ejecutó build ni tests en este cambio. Los
puntos anteriores se verificaron leyendo:

- `ferris-script/src/engine.rs`, `error.rs`, `report.rs`, `sql.rs`;
- `ferris-server/src/router/scripts/{mod,catalog,hook,method}.rs` y sus tests;
- `FerrisCore/ferris-schema/src/doctypes/scripting.rs`;
- `ferris-report/src/script.rs` y `ferris-report/src/http.rs`;
- `ferris-desk-web/src/lib/client-scripts.ts` y
  `ferris-desk-web/src/components/form/useClientScripts.ts`.

Los tests existentes cubren los eventos, la recarga, los métodos `script.*`, la
validación al guardar, el sandbox, las formas de un Script Report y el loader de
Client Script.
