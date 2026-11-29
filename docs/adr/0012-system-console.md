# ADR 0012 — System Console de solo lectura

- Estado: aceptado
- Fecha: 2026-11-29
- Relacionado: ADR 0002, ADR 0009, ADR 0011, ADR 0013

> **Nota (ADR 0013).** Client/Server Script ya se ejecutan (JS en el navegador,
> Rhai en servidor) y Script Report está implementado. La frase de esta ADR
> sobre que «no se ejecutan» describe el estado anterior; la System Console
> sigue siendo SQL de solo lectura y no evalúa scripts.

## Contexto

Frappe tiene un System Console que ejecuta JavaScript y, en algunas
instalaciones, Python contra la instancia. Es una herramienta de operador: sirve
para inspeccionar tablas, probar una consulta y descubrir qué métodos existen.

Ferris no puede copiar ese modelo sin romper dos decisiones ya tomadas:

- la CSP del Desk no permite `unsafe-eval`, así que el navegador no ejecuta
  scripts arbitrarios escritos por un usuario;
- `/api/method` es un registro de handlers Rust, no un despachador de código
  dinámico.

Al mismo tiempo, un `System Manager` necesita una vía para inspeccionar la base
sin abrir un canal SQL crudo ni añadir un segundo motor de permisos.

## Decisión

**La consola es una fachada de solo lectura sobre el runner de informes.** El
servidor vive en `ferris-server/src/router/console.rs` y se monta con la feature
`report`, dentro del router autenticado y bajo el mismo gate CSRF que el resto
de la API (`GET` queda exento por método). La pantalla vive en
`ferris-desk-web/src/pages/ConsolePage.tsx`, ruta `/desk/console`, y se enlaza
desde Ajustes.

### Superficie

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/api/console/methods` | los nombres registrados en `state.api.methods`, para descubrir la API Rust que sí existe |
| `POST` | `/api/console/query` | `{ "sql": "...", "limit": 10000 }` → `{ columns, rows, total, truncated }` |
| — | `/desk/console` | editor SQL, límite, resultados dinámicos y catálogo de métodos con insertar/copiar; `Ctrl`/`Cmd`+`Enter` ejecuta |

- `POST` acepta **una** sentencia `SELECT` o `WITH`. El cuerpo se parsea solo
  después de autorizar; un cuerpo que no sea un objeto con `sql` string y
  `limit` numérico opcional responde `400`.
- La ejecución pasa por `ferris_report::ReportEngine::run`, el mismo runner que
  los Query Reports guardados. Ese motor aplica `validate_read_only`: una sola
  sentencia, empieza por `SELECT`/`WITH`, y rechaza keywords de mutación/DDL tras
  enmascarar literales, identificadores y comentarios. La consola no reimplementa
  ni relaja esa validación.
- El motor se construye con `ReportEngine::new` (sin `read_guard`) porque el rol
  ya se comprobó antes. No hay un guard por DocType: `System Manager` y
  `Administrator` ya pueden leer toda la instancia, y un guard que nombrara
  `Console` sería teatro. Este motor no se reutiliza fuera de este módulo.
- El resultado conserva la forma estable del runner: columnas, filas, total y
  `truncated`. El runner falla si el resultado excede el tope en vez de truncar
  en silencio; por eso una respuesta correcta publica `truncated: false`.

### Autorización

- Solo `System Manager` o `Administrator`. Cualquier otro rol recibe `403` en
  ambas rutas, antes de leer el cuerpo: un rol menor no aprende la forma de la
  petición.
- El rol es la frontera de seguridad. El lexer de solo lectura **no** es un
  sandbox por tabla: un `SELECT` que nombre cualquier tabla puede leerla. Eso es
  deliberado y coincide con el runner de informes guardados; la autorización,
  no el escáner SQL, es lo que mantiene esta superficie en manos de un
  administrador.

### Límites

- SQL de entrada: 100 KiB.
- Filas: 10 000 (`limit` se recorta a ese máximo; no se confía en el cliente).
- Tiempo: 15 s de reloj de pared por ejecución.
- Ritmo: 10 consultas por minuto y usuario, en ventana deslizante; al agotarse
  responde `429` con `Retry-After: 60`. Esto también acota cuántos hilos del
  runner puede aparcar una sola sesión.

### Por qué no se ejecuta JavaScript ni Python

- El Desk no evalúa scripts: la CSP prohíbe `unsafe-eval` y no se va a relajar
  para una consola.
- El servidor no tiene un intérprete embebido ni un sandbox de scripts. Añadirlo
  sería un proyecto aparte (aislamiento, cuotas, sistema de tipos, auditoría),
  no un endpoint.
- `Client Script` y `Server Script` siguen existiendo como DocTypes editables,
  pero **no se ejecutan**. El Desk lo declara en lugar de simularlo.

### Lo que no se hizo

- **Historial y export de consultas**: la pantalla ejecuta y pinta el resultado,
  pero no guarda un historial ni exporta a CSV; cada petición es efímera.
- **Escrituras, DDL, transacciones o múltiples sentencias**: no hay camino para
  ellas; el runner las rechaza.
- **Sandbox por tabla/fila**: no se implementa; el rol es la frontera.
- **Auditoría de consultas**: el `Activity Log`/`API Request Log` existente sigue
  siendo la traza de acceso; no se registra el SQL.

## Consecuencias

- Un administrador puede inspeccionar la base y descubrir los métodos Rust sin
  abrir un canal SQL crudo ni un evaluador de scripts.
- La consola comparte validación, tope de filas y deadline con Query Report: no
  hay dos reglas de solo lectura que se puedan desincronizar.
- Un error de base de datos no devuelve el SQL al llamante; usa la taxonomía de
  error de Core.
- La pantalla es una puerta, no la cerradura: un rol menor ve por qué la consola
  es de administración y no llama a los endpoints, pero el servidor revalida el
  rol en cada petición.
- Si en el futuro se añade un runner de scripts, tendrá su propia decisión de
  aislamiento; no se conectará a esta consola por conveniencia.

## Verificación

`ferris-server/src/router/console.rs` incluye pruebas de:

- rol menor rechazado en `GET` y `POST` (`403`, sin eco de la petición);
- consulta vacía y consulta por encima de 100 KiB (`400`);
- mutación rechazada antes de ejecutarse y múltiples sentencias rechazadas;
- `SELECT` con columnas, filas y total;
- `GET /api/console/methods` lista los handlers registrados;
- el limitador separa el presupuesto por usuario y el `limit` se recorta al
  máximo.

En el Desk, `lib/console.test.ts` cubre el gate de roles, los parsers
defensivos, el error con las dos formas del servidor y la petición con límite
opcional; `pages/ConsolePage.test.tsx` cubre la pantalla de rol insuficiente sin
llamar a los endpoints, los resultados dinámicos, la ejecución por teclado, la
inserción de un método y el error del servidor.

Esta ADR es documentación: no se ejecutó build ni tests en este cambio. Las
rutas, límites y símbolos citados se verificaron leyendo `console.rs`,
`ferris-report/src/query/engine.rs`, `ferris-server/src/router/build.rs`,
`ConsolePage.tsx` y `lib/console.ts`.
