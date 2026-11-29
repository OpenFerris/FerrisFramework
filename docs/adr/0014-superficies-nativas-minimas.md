# ADR 0014 — Superficies nativas mínimas

- Estado: aceptado
- Fecha: 2026-11-29
- Relacionado: ADR 0002, ADR 0007, ADR 0009, ADR 0013

## Contexto

El producto llegó a tener tres constructores visuales en el Desk: el portal de
`Web Form` generado desde `Web Form Field`, el Print Format Builder con
membrete, watermark y presets, y una UI de correo con `ReplyDialog` y un alias
de inbox. Los tres duplicaban una superficie que el servidor ya resolvía de otra
forma, crecían con cada caso de Frappe y hacían que la paridad dependiera de un
editor que nadie más consumía.

Al mismo tiempo, la extensión real del producto es la app WASM: publica páginas,
dashboards, widgets y métodos, y puede leer y escribir los mismos DocTypes por
la API. Un constructor visual no es una capacidad del host; es una aplicación
que usa esa API.

## Decisión

**Las superficies nativas hacen lo mínimo, sin constructores visuales.** El
portal es HTML/JS/CSS crudo, Print es el motor más un visor simple y Email es una
API sobre los DocTypes. Una app WASM extiende o sobrescribe métodos publicados;
no se añaden constructores al host.

### Portal y Web Forms: HTML, JavaScript y CSS crudos

`Web Page` y `Web Form` guardan `html`, `javascript` y `css`. Cuando `html` no
está vacío, la ruta publicada sirve ese documento tal cual:

- el CSS se inyecta en `<head>` (o al principio del body si no hay head);
- el JavaScript se inyecta en `<body>` como `<script nonce="…">`;
- **todos** los `<script>` del documento reciben el nonce CSP de la respuesta.

No hay `Web Form Field`, lista de campos, render desde metadata ni preview de
formulario. El editor es el formulario genérico del `DocType`. Un `Web Page`
sin `html` conserva el camino legacy `main_section` (Markdown o HTML saneado por
allowlist y el chrome de `Website Settings`); un `Web Form` sin `html` es una
página vacía, no un formulario inventado.

Una página o un formulario solo se sirven si están `published`; un borrador es
un `404`, nunca un preview. `robots.txt` y `sitemap.xml` se mantienen.

#### El `POST` de un `Web Form`

La ruta del formulario monta un único handler de alta. El orden importa:

1. resolver la ruta (`404`);
2. limitar por IP y por sesión (`429`);
3. leer el cuerpo, JSON o `application/x-www-form-urlencoded` (el JSON está
   topado a 256 KiB);
4. comprobar CSRF (`403`);
5. autorizar al llamante (`401`);
6. validar y escribir con el motor del `DocType` destino.

El cuerpo debe ser un objeto. Las columnas del motor (`name`, `docstatus`,
`owner`, `creation`, `modified`, `modified_by`, `amended_from`,
`workflow_state`, …) se rechazan, no se ignoran. Se crea **un** documento en
`doc_type` y se responde `{ "ok": true, "name": … }`. La página decide qué
mostrar; el servidor no genera campos ni HTML de respuesta.

Un invitado solo puede escribir si la fila tiene `allow_guest`, no exige login y
el destino es `Lead` o `Contact`. Un usuario con sesión pasa por `DocStore` como
ese usuario, así que el motor aplica los permisos del `DocType` destino. El
rate limit es de 10 envíos por 120 s, con una cubeta por IP y otra por sesión;
las cabeceras de proxy no se usan para inventar una IP.

No hay subida de adjuntos, formularios multi-paso ni editor visual de HTML. Eso
es deliberado: un formulario con adjuntos o varias fases exige una app o una
página propia, no un constructor en el core.

### Print: motor, tres rutas y un visor simple

`Print Format` es la única fuente del layout: `doc_type`, `engine`
(`Jinja`/`Typst`), `template`, `template_dir`, `parameters`, `sample_data`,
papel, márgenes, orientación, escala y `enabled`. `Print Settings` es el Single
con los valores por defecto de papel, orientación y escala. El editor es el
formulario genérico del `DocType`.

| Método | Ruta | Qué hace |
|---|---|---|
| `GET` | `/api/print/formats/{doctype}` | formatos guardados válidos más el builtin |
| `POST` | `/api/print/preview/{doctype}` | render de preview contra el servidor |
| `POST` | `/api/print/{doctype}/{name}` | render real del documento, PDF/HTML/SVG/PNG |

`POST /api/print/{doctype}/{name}` lee el documento con `Permission::Print`, así
que quien puede leer pero no imprimir es rechazado por el motor antes de
renderizar. La fila `Print Format` se lee en contexto de sistema: es una
definición de layout, no dato por usuario; exigir `Read` sobre `Print Format`
convertiría imprimir en una operación de administrador.

El Desk solo tiene el diálogo simple: formato guardado o builtin, salida
PDF/HTML, preview y botones de imprimir/descargar. La geometría se edita en el
`Print Format`; el diálogo no la duplica.

Se retiraron el Print Format Builder, `Letterhead`, `watermark`, los presets y
sus endpoints (`/api/print/letterheads`, `/api/print/presets`). No hay cabecera,
pie, logo ni marca de agua en el motor. Un operador que necesite un layout
complejo lo escribe en la plantilla del `Print Format` o lo implementa en una
app.

### Email: API mínima, sin UI propia

La UI es el listado y el formulario genéricos de los DocTypes (`Inbound Email`,
`Email Template`, `Email Group`, …). El host expone cuatro rutas:

| Método | Ruta | Qué hace |
|---|---|---|
| `POST` | `/api/email/send` | encola un mensaje compuesto |
| `POST` | `/api/email/inbox/{name}/reply` | responde a un `Inbound Email` |
| `POST` | `/api/email/inbox/{name}/status` | archiva o cambia el estado |
| `POST` | `/api/email/groups/{name}/send` | escribe a los miembros de un grupo |

Todas están dentro del router autenticado y del gate CSRF, exigen `System
Manager`, usan siempre la cuenta configurada como remitente y limitan los
destinatarios, cabeceras y cuerpo. El grupo respeta las bajas y añade el footer
del hub. No hay ejecución de JavaScript/Python ni un segundo motor de correo.

Se retiraron `ReplyDialog`, `lib/email.ts` y el alias `/desk/email/inbox`. Siguen
fuera los adjuntos salientes y entrantes, el unsubscribe público con token
firmado, la navegación de carpetas IMAP y un composer/bandeja dedicados.

### Extensión: apps WASM por métodos publicados

Una app WASM declara `descriptor.method.overrides` y resuelve la cadena con
`data::call-method`. Ese es el mecanismo para reemplazar una capacidad del host
o de otra app; el host mantiene una cadena ordenada (base → apps) y
`call-method` ejecuta la siguiente entrada. Una app también puede publicar
páginas, dashboards, widgets y sus propios DocTypes.

La regla es explícita: **las features nativas no crecen con constructores
visuales**. Si un operador quiere un builder de portal, de print o de correo,
es una app que lee y escribe los mismos DocTypes y llama a los mismos endpoints.
El core conserva el motor y el contrato; la app conserva la composición visual.

## CSP, nonce y límites de confianza

- `html`, `javascript` y `css` son código de administrador (`System Manager`),
  no dato de llamante. Se sirven sin sanear a propósito; la CSP no se relaja.
- El nonce se acuña por respuesta y se estampa en todos los `<script>`. Un
  `onclick="…"` sigue bloqueado y un `<script>` sin nonce no se ejecuta: el
  código del sitio va en `<script>` o en el campo `javascript`.
- `script-src` mantiene `'self'`, `'nonce-…'` y `blob:` (el módulo de Client
  Script); no hay `unsafe-eval`. `connect-src` sigue en `'self'`.
- El HTML legacy de `Web Page.main_section` sí pasa por la allowlist compartida;
  el HTML crudo nuevo no. La diferencia es la decisión de confianza, no un
  olvido.
- El `POST` del portal valida CSRF, autorización, tamaño, rate limit y destino;
  el motor vuelve a validar el documento. Nunca se confía en el HTML que envía
  la página.
- Print lee el documento con `Permission::Print`; Email exige `System Manager` y
  un remitente fijo. Ninguna superficie acepta un `From`, una ruta de plantilla
  o un `DocType` arbitrario del cuerpo sin pasar por el motor.

## Lo que no se hizo

- Un builder visual de portal, print o correo dentro del host.
- `Web Form Field`, render de formularios desde metadata, portal autenticado,
  `/api/website/*`, `PortalPage` o `WebPreviewDialog`.
- Adjuntos en el portal, multi-paso, editor visual de HTML o blog persistente.
- Print Format Builder, `Letterhead`, watermark, presets o cabecera/pie/logo en
  el motor.
- Un composer, inbox o Reply propios; adjuntos de email, unsubscribe público o
  carpetas IMAP.
- Evaluación de JavaScript/Python en el servidor; los scripts de servidor son
  Rhai (ADR 0013).

## Consecuencias

- Menos superficie nativa que mantener y una paridad más honesta: lo que falta
  se declara, no se simula con un editor a medio hacer.
- El portal es código del sitio; un `Web Page`/`Web Form` publicado puede servir
  cualquier HTML de administrador. La CSP y el nonce son la única barrera, y por
  eso la autoría es de `System Manager`.
- Print conserva el motor y la geometría, pero no promete membrete ni marca de
  agua. Un layout complejo vive en la plantilla o en una app.
- Email conserva la API y los DocTypes; una bandeja propia es una app, no una
  pantalla del core.
- Una app WASM puede sobrescribir un método publicado sin que el host cambie;
  el core no gana un constructor por cada extensión.

## Verificación

Esta ADR es documentación: no se ejecutó build ni tests en este cambio. Los
puntos anteriores se verificaron leyendo:

- `ferris-website/src/website/{page,form}.rs`,
  `ferris-website/src/doctypes.rs` y `ferris-server/src/router/pages.rs`;
- `ferris-server/src/router/security.rs` (CSP y nonce);
- `ferris-print/src/{lib,doctypes}.rs` y `ferris-print/src/http/*`;
- `ferris-server/src/router/email.rs`;
- `ferris-desk-web/src/components/form/PrintDialog.tsx`,
  `ferris-desk-web/src/lib/client-scripts.ts` y los componentes retirados
  (`PortalPage`, `WebPreviewDialog`, `ReplyDialog`, `PrintFormatBuilder*`).

Los tests existentes cubren el HTML crudo y el nonce, el `POST` del portal con
sus gates, los límites del sandbox, los endpoints de print y la API de email.
