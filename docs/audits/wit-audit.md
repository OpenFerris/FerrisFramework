# Auditoría del contrato WIT — diseño final 0.4.0

**Fecha:** 2026-12-01
**Revisión:** 2026-12-04 (cifras del contrato vigente: 16 interfaces, 14 imports;
se conserva el diseño original como contexto)
**Contrato:** `ferris-wasm/wit/ferris.wit` (`ferris:framework@0.4.0`)
**Objetivo:** comprobar que una app puede extender el host, con una API
ergonómica, eficiente y sin boilerplate.

---

## 1. Estructura

**16 interfaces**, 9 exports y 21 capacidades.

| Interfaz | Funciones | Responsabilidad |
|---|---:|---|
| `types` | — | error, request, headers, client-identity, capabilities, grants, auth, HTTP policy, TLS, streams |
| `data` | 14 | documentos, listas, escritura, agregados, naming, rename, status, metadata, métodos |
| `http` | 1 | `send` |
| `streams` | 7 | connect/listen/send/close/describe/read-state/write-state |
| `datagrams` | 7 | UDP y raw |
| `dns` | 3 | serve/update/stop |
| `platform` | 6 | usuario, permisos, grants, features, contexto, log |
| `config` | 4 | get/set/list/delete |
| `cache` | 4 | get/set/delete/clear |
| `jobs` | 6 | schedule/enqueue/enqueue-id/status/cancel/list |
| `pki` | 4 | sign/ca/revoke/is-revoked |
| `process` | 4 | run/spawn/wait/kill |
| `events` | 2 | publish/notify |
| `descriptor-ui` | — | theme, folder, workspace, method, form-view, widgets, dashboards, website, config |
| `descriptor-network` | — | route/route-kind |
| `descriptor` | — | `declaration` + `descriptor { capabilities, declarations, version }` |

El world `ferris-app` importa 14 interfaces (13 de servicio más `descriptor`)
y exporta `describe`, `handle-request`, `doctype-event`, `handle-stream`,
`handle-stream-event`, `handle-datagram`, `handle-job`, `ui-asset` y
`ui-widget`.

---

## 2. Ergonomía: `describe()` sin boilerplate

Antes una app rellenaba ~20 campos, casi todos vacíos. Ahora:

```wit
record descriptor {
    capabilities: list<capability>,
    declarations: list<declaration>,
    version: option<string>,
}

variant declaration {
    route(route),
    theme(theme),
    folder(folder),
    workspace(workspace),
    method(method),
    form-view(form-view),
    widget(widget-def),
    dashboard(dashboard),
    website(website-route),
    config(config-item),
    locale(string),
    asset(string),
    subscription(string),
    auth-mode(route-auth),
    http-policy(http-policy),
    tls-client(tls-client),
    tls-server(tls-server),
    requires-app(string),
}
```

Una app declara solo lo que usa:

```rust
Descriptor {
    capabilities: vec![Capability::Routes, Capability::DocstoreRead],
    declarations: vec![
        Declaration::Route(route),
        Declaration::Method(ping),
        Declaration::Locale("en".into()),
    ],
    version: None,
}
```

No hay `ui-extensions` con slots libres: `form-view` es la única extensión de
formulario. Las páginas, dashboards, widgets y website siguen siendo
declaraciones independientes.

---

## 3. Nombres y sintaxis

- Acciones cortas: `list`, `get`, `write`, `apply`, `send`, `open`, `close`,
  `serve`, `publish`.
- Records en singular: `document`, `filter`, `query`, `route`, `theme`.
- Interfaces por dominio: `http`, `streams`, `datagrams`, `dns`, `jobs`, `pki`,
  `process`, `events`, `config`, `cache`.
- `%list` y `%record` solo donde WIT lo exige por palabra reservada.
- `data.write-op` evita la colisión del record `write` con la función `write`.
- `form-view` nombra la única superficie de formulario.
- `requires-app` expresa dependencias de arranque en la misma lista.

---

## 4. Cobertura para extender el host

| Necesidad | Cobertura |
|---|---|
| DocTypes, campos, índices, Singles, child tables, virtuales | archivos `plugins/<app>/doctypes/*.json` (metadatos durables, fuera de `describe`) |
| CRUD/list/count/aggregate/naming/rename/status | `data.*` |
| Rutas HTTP y streams | `descriptor-network.route` + `handle-request`/streams |
| Formulario propio, dashboards, widgets, website | `form-view`, `widget`, `dashboard`, `website` |
| Temas, workspaces, assets, locales, config | declaraciones |
| Métodos API y overrides | `declaration.method` + `data.call` |
| Jobs/cron | `jobs.*` + `handle-job` |
| Red | `http.send`, `streams.*`, `datagrams.*`, `dns.*` |
| Seguridad/PKI/procesos | `pki.*`, `process.*` |
| Contexto, logs, caché, config | `platform.*`, `cache.*`, `config.*` |
| Instalación/migración/desinstalación | route-ids `app-install`/`app-migrate`/`app-uninstall` |
| Virtual DocType/DocField | `virtual-call`/`virtual-field` |

---

## 5. Rendimiento

- `apply` es una transacción; `get` es batch; `count`/`aggregate` no materializan
  filas; `list-json` serializa el sobre una vez.
- `cache` por app con TTL y topes; `jobs` para trabajo largo; epoch/deadline de
  wasmtime; límites de body/scan.
- `list` tipado para páginas simples; `list-json` para OR/search/gramática del
  Desk.
- Providers virtuales síncronos: cachear/lotes; el contrato lo documenta.

---

## 6. Decisiones de diseño

- **Sin legacy**: no hay alias de los nombres antiguos. La versión sigue 0.4.0
  porque es dev.
- **Un solo descriptor**: `declarations` sustituye las listas planas; el host
  proyecta por variante.
- **Una sola UI extension**: `form-view`; no se reintroducen slots.
- **WASI**: reloj, random, stdio y `/world` con `wasi:filesystem`; sockets solo
  por `http`/`streams`/`datagrams`/`dns`.
- **Errores**: las nueve variantes de `types.error` están tipadas; `unsupported`
  y `unimplemented` viajan del guest al host como `501`, no como `internal`.
- **Dependencias**: `requires-app` + orden topológico; ciclos y ausencias fallan
  el arranque/instalación.
- **Jobs**: `enqueue-id`/`status`; `enqueue` se conserva por compatibilidad.

---

## 7. Verificación

- `wasm-tools component wit ferris-wasm/wit/ferris.wit` OK.
- `cargo test -p ferris-wasm -p ferris-server -p ferris-cli` — **715 pruebas, 0 fallos**; fixtures reconstruidos.
- `wasm-tools component wit` y `cargo check --all-targets`/`check-cli` — OK.
- `cargo check-cli`, `cargo check --all-targets`, `cargo fmt` — OK.
- Scaffold `ferris new` generado y compilado a `wasm32-wasip2`.
- FerrisDocs actualizado a 16 interfaces y `declarations`; build del sitio verde.

**Conclusión:** el WIT queda centrado en lo que la app necesita declarar y usar;
el programador no rellena secciones vacías ni escribe nombres largos, y el host
mantiene la autoridad de permisos, red y datos.
