# Auditoría E — Plataforma (Ferris vs. Frappe «basics»)

Auditoría **estática** (lectura + `grep`), sin ejecutar builds ni tests y sin
modificar el repositorio. Fecha: 2026-11-30.

Abreviaturas usadas en las citas:

- `FW/` = `/home/stvll/environments/rust/ferris/FerrisFramework`
- `FC/` = `/home/stvll/environments/rust/ferris/FerrisCore`
- `Docs/` = `/home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs`

Veredictos: `Implementado` / `Parcial` / `Ausente` / `N/A`.

---

## Resumen

Ferris cubre bien el **núcleo de plataforma**: realtime (socket.io + SSE +
`io.publish`), cola de trabajos con Redis/SQL, scheduler cron, email
SMTP+IMAP, impresión Typst/MiniJinja, ficheros, CMS, sesiones y el contrato WIT.
La calidad de ingeniería de esas piezas es alta: hay tests de autorización,
reconexión, reintentos, dead-letter, ACL por fichero y un contrato WIT tipado y
probado (`wit_parses.rs`).

Los huecos están en la **capa operativa «bench»** y en la **coherencia de la
API pública**, no en los motores:

1. `common_site_config.json` se escribe pero **nunca se lee**; no hay
   precedencia común→sitio. Peor: `apply_site` pisa `DATABASE_URL`/`REDIS_URL`,
   invirtiendo la precedencia de Frappe (entorno > sitio).
2. `site_config.json` solo admite una lista cerrada de claves; cualquier clave
   arbitraria (`frappe.conf`) se descarta en silencio. No hay `extra_config`.
3. El contrato `Module` se aplica de forma desigual: `files`, `print` y `report`
   montan rutas y OpenAPI; `email` e `integrations` solo registran metadatos y
   sus rutas se montan a mano en `ferris-server`; realtime/jobs/scheduler/website
   ni siquiera son `Module`. La documentación dice «cada feature implementa el
   trait» y luego se contradice.
4. No hay API nativa HTTP ni comando CLI para trabajos: sólo WIT
   (`platform.enqueue-job`) y los roles `worker`/`scheduler`. Inspeccionar la
   cola exige SQL o el System Console.
5. Los assets de una app no se empaquetan ni se hashean: `/plugins/<app>/asset/*`
   sirve bytes crudos sin `cache-control`. Vite/Bun cubre solo el Desk.
6. No hay SMS. `in_sms_log` existe en el modelo y no lo lee nada.
7. No hay caché pública (`frappe.cache`): Redis solo alimenta la cola; las
   sesiones viven en `tab_session_store`.
8. No hay `X-Frappe-Site-Name`, ni sitio por defecto, ni `bench use`. El
   multi-tenant es proceso-por-sitio + despachador TCP por `Host`.
9. No hay estructura `logs/`, `env/`, `Procfile`, `config/redis*.conf` ni
   generación de nginx/supervisor.

Resumen por fila: **7 Implementado** (E1, E2, E16, E17, F1, F2, F3),
**13 Parcial** (E3, E4, E5, E6, E7, E8, E9, E10, E11, E13, E14, E18, F4),
**1 Ausente** (E15) y **1 N/A** (E12).

---

## Matriz

| ID | Feature | Veredicto | Evidencia (código) | API nativa | API WASM | Cableado | Pruebas | Docs | Notas |
|---|---|---|---|---|---|---|---|---|---|
| **E1** | Realtime pub/sub (socket.io/SSE) | **Implementado** | `FW/ferris-realtime/src/server.rs:70-93` (socketioxide, namespace `/`), `:243-248` (health/stats), `:326-343` (`install_handler`); `FW/ferris-realtime/src/handler/subscriptions.rs:24,58,97,127,172,204`; `FW/ferris-server/src/sse.rs:11-25,125-170` | socket.io en `/socket.io` sobre el listener principal; SSE `GET /events?channel=…`; SSE `GET /api/notifications/stream` (`FC/ferris-api/src/notifications.rs:69-81`); eventos de cliente `subscribe-doc/list/comments/channel`, `typing`, `set-status` | `io.publish` (`FW/ferris-wasm/wit/ferris.wit:805`), `io.notify` (`:810`), `descriptor.subscriptions` (`:1330`); enforcement en `FW/ferris-wasm/src/host/imports/io.rs:270-290` y `src/host/state.rs:352` | Rol `realtime` en `FW/ferris-server/src/router/build.rs:604-645`; feature gate `FW/ferris-server/src/server/gating.rs:43`; broadcaster SSE+socket.io `build.rs:636-644` | `FW/ferris-realtime/src/handler/tests.rs:339-423`; `FW/ferris-server/src/sse.rs:266-330`; `FW/ferris-wasm/src/host_impl/tests/policy.rs:67-105`; `FW/ferris-wasm/tests/wit_parses.rs:985` | `Docs/guias/realtime.md:6-10,102-149`; `Docs/referencia/paridad-frappe.md:37` | Best-effort y sin bus entre réplicas (`Docs/configuracion/servicios.md:134-138`). El Desk no trae cliente socket.io (grep en `ferris-desk-web/src` sin resultados): usa SSE. |
| **E2** | Background jobs / RQ / workers / scheduler | **Implementado** | `FW/ferris-jobs/src/queue/core/mod.rs:242` (`enqueue`), `:267` (`enqueue_at`), `:301` (`pop_job`), `:318` (`complete_job`); `FW/ferris-jobs/src/store/jobs.rs:202` (`claim`), `:297` (huérfanos); `FW/ferris-jobs/src/worker/processing.rs:127-134` (timeout); `FW/ferris-scheduler/src/scheduler/core/mod.rs` | **No hay endpoint HTTP ni comando CLI de cola**; se controla con los roles `worker`/`scheduler` (`FW/ferris-cli/src/commands/mod.rs:187-193`) | `platform.enqueue-job` (`ferris.wit:922`), `platform.schedule` (`:918`), `list-schedules`/`cancel-schedule` (`:926-929`); `export handle-job` (`:1422`); impl `FW/ferris-wasm/src/host/imports/platform.rs:107-138` | `[jobs]`/`[scheduler]`; Redis opcional con fallback a BD (`FW/ferris-server/src/background.rs:59-67`); arranque `run.rs:547-573`; despachador exacto+fallback `background.rs:128-148` | `FW/ferris-jobs/tests/redis_e2e.rs:54,115,154,194,229`; `FW/ferris-scheduler/tests/redis_e2e.rs:31`; `FW/ferris-jobs/src/worker/tests.rs`; `FW/ferris-wasm/tests/handle_job.rs:77` | `Docs/guias/trabajos-y-scheduler.md:32-45,47-90,121-153` | Timeout **por job** (`job.timeout`, `processing.rs:129`), no por cola. Reintentos exponenciales y dead-letter. Sin API de inspección: sólo BD, `ferris doctor` o `/api/console`. |
| **E3** | Email: envío, recepción, vinculación | **Parcial** | `FW/ferris-email/src/lib.rs:1-10`; `src/smtp.rs`; `src/imap/`; `src/inbound/`; `FW/ferris-server/src/background/email/log.rs:1-9` | 4 rutas: `POST /api/email/send`, `/inbox/{name}/reply`, `/inbox/{name}/status`, `/groups/{name}/send` (`FW/ferris-server/src/router/build.rs:545-563`) | Sólo `io.notify(to,"email",…)` (`ferris.wit:810`); **no hay import de envío/recepción/plantillas** | `[email.accounts]`; poller IMAP por cuenta (`FW/ferris-server/src/background/email/mod.rs:505-516`); cola `email` | `FW/ferris-email/src/inbound/tests.rs`; `FW/ferris-email/src/imap/tests.rs`; `FW/ferris-server/src/background/email/tests.rs:205-381` | `Docs/guias/email.md:1-25` (cuatro rutas, sin composer); `Docs/referencia/paridad-frappe.md:38` | Envío y recepción existen, pero: (a) el `Communication` saliente enlaza a la fila `Email Queue`, no a un documento de negocio (`log.rs:184-191`); (b) la API no acepta adjuntos (`FW/ferris-server/src/router/email.rs:69-89`); (c) no hay POP3; (d) el runtime se construye desde TOML, no desde el DocType `Email Account` (`Docs/guias/email.md:64-70`). |
| **E4** | Printing: Jinja/Typst, PDF, builder | **Parcial** | `FW/ferris-print/src/engine/template/mod.rs:30` (MiniJinja), `:43-45` (Typst directo); `engine/export.rs:75-111` (PDF/SVG/PNG/HTML); `http/mod.rs:153-161` | `GET /api/print/formats/{doctype}`, `POST /api/print/preview/{doctype}`, `POST /api/print/{doctype}/{name}` (`FW/ferris-print/src/http/mod.rs:153-161`); métodos base `http/methods.rs` | **No hay interfaz WIT de impresión**; una app sólo puede llamar a la API si su política HTTP de egress lo permite | `PrintModule` (`http/mod.rs:111-161`), feature `print`; `Print Format` DocType (`doctypes.rs:39-70`) | `FW/ferris-print/src/http/tests.rs:92-339` (PDF real, permisos, preview) | `Docs/guias/informes-e-impresion.md:179-196,253-260`; `Docs/referencia/paridad-frappe.md:70-73` | El motor es completo, pero **Jinja es un preprocesador a Typst**, no un render HTML estilo Frappe. El builder visual está **retirado a propósito** (`http/mod.rs:15`; `doctypes.rs:8-9`; `paridad-frappe.md:71`): por eso la fila no llega a Implementado. |
| **E5** | Sites / multitenancy / resolución por Host | **Parcial** | `FC/ferris-core/src/site/manager.rs:1-14` (layout), `:273` (`resolve_host`); `FW/ferris-cli/src/commands/multi_site.rs:53-107` (dispatcher) | `ferris site new/list/info/enable/disable/migrate/install-app/uninstall-app` (`FW/ferris-cli/src/commands/site/mod.rs:40-77`); `ferris serve --site`, `--all-sites` (`commands/mod.rs:204-222`); Host ajeno → `421` (`FW/ferris-server/src/router/build.rs:104-128`) | No: un guest no ve el sitio ni el `Host` | `sites/<site>/site_config.json`; `allowed_hosts` por proceso (`site/mod.rs:716-757`); dispatcher TCP (`multi_site.rs:259-291`) | `FC/ferris-core/src/site/tests.rs:74-115`; `FW/ferris-cli/src/commands/site/tests.rs:81-120`; `multi_site.rs:358-377` (solo parseo de Host) | `Docs/configuracion/sites.md:274-294`; `Docs/guias/multi-tenant.md:10-17` | **No existe `X-Frappe-Site-Name`** (grep sin resultados en FW+FC). **No hay sitio por defecto ni `bench use`** (grep `serve_default_site/default_site` sin resultados). El dispatcher `--all-sites` es TCP L4: sin HTTP/2 y con TLS delante (`multi_site.rs:13-21`). |
| **E6** | Site config, common config, precedencia, env | **Parcial** | `FC/ferris-core/src/site/config.rs:66-96` (`SiteConfig`), `:133-189` (parseo), `:223-267` (`SiteFile`); `manager.rs:381-388` (`ensure_common_config`) | Sólo ficheros JSON + CLI; no hay API HTTP de configuración de sitio | `platform.config-*` existe (`ferris.wit:906-912`) pero es **config por app**, no del sitio | `apply_site` reescribe BD/Redis/files/apps/i18n (`FW/ferris-cli/src/commands/site/mod.rs:656-683`); env en `FW/ferris-cli/src/config/load.rs:90-108` | `FC/ferris-core/src/site/tests.rs:358` (round-trip claves Frappe); `FW/ferris-cli/src/commands/site/tests.rs:34-66` | `Docs/configuracion/sites.md:102-162` (admite que common no se relee); `Docs/referencia/variables-entorno.md:62-71` | **Crítico:** `common_site_config.json` se crea y nunca se lee (sólo `ensure_common_config` lo escribe); no hay precedencia common→site. **Precedencia invertida**: `apply_site` corre después del loader y pisa `DATABASE_URL`/`REDIS_URL` (sitio > entorno, al revés que Frappe). Claves desconocidas se descartan (sin `flatten`/`deny_unknown_fields`); no hay `extra_config`. |
| **E7** | Apps: crear, estructura, hooks, modules, patches, public/templates/www, install | **Parcial** | `FW/ferris-cli/src/commands/new/command.rs:108-124` (scaffold); `new/structure.rs:5-13`; `build.rs:87-118` (paquete: wasm, `plugin.toml`, `world/`, `assets/`); `FC/ferris-core/src/site/apps.rs:143,202` (install/uninstall) | `ferris new`, `ferris build`, `ferris app install/remove/enable/disable`, `ferris site install-app/uninstall-app` (`commands/mod.rs:439-503`, `site/mod.rs:540-582`); `apps.txt` (`manager.rs:43`) | `descriptor` completo (`ferris.wit:128-130,1122-1124,1300-1345`); `schema.declare-doctype` (`:533-543`); export `doctype-event`, `handle-request`, `ui-asset`, `ui-widget` | Instalación copia la plantilla `world/` y fija versión (`Docs/configuracion/sites.md:74-92`); `ferris migrate` aplica customizaciones (`FW/ferris-cli/src/commands/migrate.rs:77-86`) | `FW/ferris-cli/src/commands/new/tests.rs`; `FC/ferris-core/src/site/tests.rs:129,180,279,333`; `FC/ferris-core/src/site/tests.rs:358` | `Docs/apps/index.md:35-62`; `Docs/apps/building.md:46,165,183`; `Docs/getting-started/estructura-proyecto.md:84-100` | **No hay** `hooks.py`, `modules.txt`, `patches.txt`, `templates/`, ni `www/` como directorios. Equivalentes: descriptor WIT + `DocType Event`/Client Script, un módulo por app (no varios módulos agrupados), migraciones SQL generadas + customizaciones (no patches de datos one-shot), y `descriptor.website` + SPA (`ferris-desk-web/src/lib/plugin-routes.ts:57-80`). |
| **E8** | Directory structure (apps/sites/logs/config/env/Procfile) | **Parcial** | `FW/ferris-cli/src/commands/init.rs:41-64`; `FC/ferris-core/src/site/manager.rs:1-14`; `FW/ferris-cli/src/commands/new/config_files.rs:15-47` | `ferris init` crea `config/ferris.toml`, `apps/` y `sites/` (más `.gitignore` y `common_site_config.json`) | n/a | Raíces `FERRIS_SITES_DIR`/`FERRIS_APPS_DIR` (`manager.rs:95-117`) | `FW/ferris-cli/src/commands/init.rs:98-117` | `Docs/getting-started/estructura-proyecto.md:84-100`; `Docs/configuracion/sites.md:17-48` | **No hay** `logs/`, `env/`, `Procfile`, `sites/assets/` ni `config/redis_*.conf`. Los logs van a stdout (`FW/ferris-cli/src/main.rs:61`); no hay gestor de procesos. |
| **E9** | Static assets: `/assets`, `/files`, privados, backups | **Parcial** | `FW/ferris-server/src/router/desk.rs:80-103` (`/assets`, `/pkg`, hash + cache); `FW/ferris-files/src/http.rs:115-116` (`/api/files`), `:477-530` (firma); `src/signed_url/mod.rs:46` (`/files`) | `/assets/*`, `/pkg/*`; `GET/POST /api/files`, `GET/DELETE /api/files/{id}`, `GET /files/{path}?expires&signature`; `ferris backup/restore` (`commands/backup.rs:41-85`) | No hay import de ficheros; el guest escribe en `/world/files` (`Docs/guias/archivos.md:18-21`) | Feature `files`; `[files] local_path`; backups a directorio local | `FW/ferris-files/src/http.rs:808-863`; `src/signed_url/tests.rs:171-220`; `FW/ferris-cli/src/commands/backup.rs:699-812` | `Docs/guias/archivos.md:52-110`; `Docs/operaciones/backup-y-migraciones.md:6-105` | **No existe `/private/files/*`** (grep: sólo aparecen rutas de layout en `site/mod.rs:625`). **No existe `/backups/*`** (grep sin resultados). Los backups son CLI y solo SQLite (`backup.rs:6-13`). |
| **E10** | Asset bundling (build/watch/hash/npm/helpers/lazy) | **Parcial** | `FW/ferris-desk-web/package.json:8-12` (Vite/Bun); `vite.config.ts:98`; `FW/ferris-cli/src/commands/build.rs:117` (solo crea `assets/`) | Desk: `bun run build` → `dist/` con hash; apps: sin build | `ui-asset(path)` devuelve bytes (`FW/ferris-wasm/src/plugin/exports.rs:557-569`); sin hash ni bundling | `/plugins/{name}/asset/{*path}` (`FW/ferris-server/src/router/plugin_http.rs:79-116`) | El gate del Desk es `bun run build`; no hay test de bundler de apps | `Docs/frontend/index.md:95-110`; `Docs/apps/ui-extensions.md:180-191`; `Docs/operaciones/despliegue.md:142-166` | **No hay** compilación de `.js/.ts/.vue/.css/.scss/.sass/.styl/.less` para apps, ni `watch` de assets, ni hash, ni `include_script`/`bundled_asset`, ni `frappe.require`. Vite cubre solo el Desk. `ferris dev` vigila `.rs/.wit/.toml/.lock` (`dev/watch.rs:50-56`). |
| **E11** | Architecture / bench init (venv, web/redis/node) | **Parcial** | `FW/ferris-cli/src/commands/init.rs:41-64`; `compose.yaml:45-75` (Postgres/Redis); `Dockerfile:20-56` (Bun + toolchain) | `ferris init`, `ferris serve/run/dev`; dependencias vía imagen/contenedor | n/a | Servicios externos en compose; el binario no aprovisiona Redis ni Node | `init.rs:98-117` | `Docs/getting-started/instalacion.md:22-43`; `Docs/operaciones/despliegue.md:137-166` | `bench init` no tiene equivalente completo: no crea virtualenv, no instala la app base, no genera config de Redis ni construye assets. `ferris init` sólo crea el esqueleto; `ferris dev` construye el bundle del Desk si falta. |
| **E12** | Multi-tenant por puerto (`why`) | **N/A** | `FW/ferris-cli/src/commands/multi_site.rs:1-21`; `Docs/guias/multi-tenant.md:10-17` | `--all-sites` = un proceso por sitio y un puerto público con despacho por `Host`; también se puede lanzar cada sitio en su `--port` | n/a | `sites/` + `tenant` | `multi_site.rs:358-377` (solo unidad); sin prueba end-to-end localizada | `Docs/guias/multi-tenant.md:10-17`; `Docs/configuracion/sites.md:292-294` | Frappe usa varios bench/venv en puertos distintos para **versiones** distintas. Ferris fija la versión por **copia del wasm en el sitio** (`app_versions`) y aísla por proceso/BD; no necesita un registro de puertos y no lo tiene. Un operador puede usar `--port` a mano, pero no es una característica gestionada. |
| **E13** | Deployment: nginx/supervisor | **Parcial** | `FW/ferris-cli/src/commands/deploy.rs:25-45` (orquestación), `:47-75` (docker), `:77-93` (k8s), `:95-102` (serverless falla), `:125-236` (binary) | `ferris deploy --target docker`/`kubernetes`/`binary`; `serverless` falla explícitamente | n/a | Docker Compose/K8s documentados; TLS y proxy externos | `deploy.rs:294-368` (serverless, binario ausente, sin ficheros privados) | `Docs/operaciones/despliegue.md:32-135,181-237` | **No genera** nginx ni supervisor/Procfile; el snippet de nginx es manual (`despliegue.md:206-226`). No hay `restart_supervisor_on_update` ni equivalente: se delega en el orquestador. |
| **E14** | Cache Redis / sesiones | **Parcial** | `FC/ferris-auth/src/login/session_store.rs:129-140,563` (`DbSessionStore`); `login/wiring.rs:33-47` (cookie, HttpOnly, SameSite, expiración); `login/config.rs:44,56` (`max_sessions_per_user=5`) | Cookie de sesión (`ferris_session`/`__Host-ferris_session`); no hay endpoint de caché | **No hay import de caché** en WIT | `tab_session_store` en la BD del sitio; Redis solo para colas/scheduler | `FC/ferris-auth/tests/session_store_live.rs:71`; `FC/ferris-auth/src/login/tests.rs:90-257` | `Docs/operaciones/seguridad.md:11-38`; `Docs/operaciones/produccion.md:53-66` | Sesiones: sí, en BD (no Redis). Caché: **no hay API pública** (`grep 'pub struct Cache\|cache_get'` sin resultados); sólo cachés internas privadas (`FC/ferris-auth/src/user_permission.rs:51 mod cache`) y de metadatos. No existe `frappe.cache`. |
| **E15** | SMS | **Ausente** | No hay crate, módulo, DocType ni transporte; `grep -rni` de `twilio` / `sms` sólo devuelve un fixture (`FW/ferris-integrations/src/runtime/automation.rs:342`) | Ninguna | `io.notify` sólo admite `email`, `push`, `in-app`, `webhook`, `all` (`FW/ferris-wasm/src/host_impl/notification.rs:20-67`) | Ninguno | Ninguna | No hay página en FerrisDocs | El campo `in_sms_log` existe en `FC/ferris-schema/src/registry/types.rs:160` y **no lo lee nada**. Es superficie muerta. |
| **E16** | Web Pages | **Implementado** | `FW/ferris-website/src/doctypes.rs:52,109` (`Web Page`, `Web Form`); `FW/ferris-server/src/router/pages.rs:90-123` (guard de rutas), `:195-303` (POST de formulario) | Catch-all CMS: `GET` página/`POST` formulario; `GET /robots.txt`, `/sitemap.xml` (`FW/ferris-server/src/router/build.rs:686-700`) | `descriptor.website` + componentes (`ferris.wit:1247-1253,1327`); el Desk los resuelve en `ferris-desk-web/src/lib/plugin-routes.ts:57-80` | Feature `cms`; `Website Settings` | `FW/ferris-server/src/router/pages.rs:590-702`; `FW/ferris-website/src/website/tests.rs` | `Docs/guias/sitio-publico.md:1-9,246-252`; `Docs/referencia/paridad-frappe.md:39,98` | Sin editor visual, adjuntos ni multi-paso (declarado). Existe un `Blog`/`BlogPost` **en memoria** (`FW/ferris-website/src/website/blog.rs:1-15`, `lib.rs:15`) sin DocType ni rutas: API de crate no cableada; la docs dice «Blog: No» (`paridad-frappe.md:99`) y eso es correcto a nivel de producto. |
| **E17** | Extensibilidad por apps | **Implementado** | `FC/ferris-api/src/method.rs:113-184` (cadena de overrides), `:392-418` (tests); `FW/ferris-wasm/src/descriptor/method.rs:19-30`; `FW/ferris-wasm/src/host/imports/data.rs:233` (`call-method`) | `descriptor.method.overrides` + `POST /api/method/{method}`; `DocType Event`/Client Script | `describe()` completo (doctypes, routes, themes, workspaces, methods, dashboards, widgets, website, assets, subscriptions, config, locales); `schema.declare-doctype`; `data.call-method` | Plugin loader + `ferris migrate` aplica `customizations/*.json`; `MethodRegistry` al boot | `FC/ferris-api/src/method.rs:392-418`; `FW/ferris-wasm/tests/wit_parses.rs:1578`; `FW/ferris-server/src/router/scripts/hook.rs` | `Docs/apps/descriptor.md`; `Docs/apps/wit.md`; `Docs/guias/scripts.md`; `Docs/referencia/paridad-frappe.md:110-113` | No hay hooks.py/Python; la extensión es WIT + Rhai + customizaciones. La app puede declarar rutas, métodos y UI, pero no parchear el DOM (ADR 0007). |
| **E18** | RAD / batteries / easy deployment | **Parcial** | `FW/ferris-cli/src/commands/new/` (scaffold), `build.rs`, `generate.rs`; `FW/ferris-server/src/host_features.rs:23-37` (13 features); `deploy.rs` | CLI amplia (`init/new/dev/serve/run/build/app/migrate/deploy/site/tenant/...`, `commands/mod.rs:44-109`) | El contrato WIT cubre datos, red, scheduler, config, PKI y procesos | Matriz de features + gates de arranque (`FW/ferris-server/src/server/gating.rs:1-60`) | Gates en `AGENTS.md §4`; no ejecutados aquí | `Docs/referencia/paridad-frappe.md`; `Docs/getting-started/*` | «Batteries included» se cumple en motores, no en operación: falta provisión de bench (E11), bundling de apps (E10), config común (E6), SMS (E15) y generadores de despliegue (E13). |
| **F1** | REST `/api/resource`, `/list`, `/api/method`, `/api/single` | **Implementado** | `FC/ferris-api/src/router/routes.rs:128-195` | `GET/POST /api/resource/{doctype}`, `POST /api/resource/{doctype}/list`, `GET/PUT/DELETE /api/resource/{doctype}/{name}`, `GET/PUT /api/single/{doctype}`, `POST /api/method/{method}`, `/api/jsonrpc`, `/api/batch`, `/api/openapi.json` | n/a (es la cara nativa del mismo motor) | Router único + CSRF + auth (`routes.rs:22-124`) | `FC/ferris-api/src/router/tests/document_routes.rs:5-47`; `FC/ferris-api/tests/architecture.rs:10` | `Docs/api/recursos.md`; `Docs/api/metodos-rpc-graphql.md` | `list` es `POST` (Frappe también); no hay `GET /api/resource/{doctype}/list` con query string. |
| **F2** | WIT `data` completo | **Implementado** | `FW/ferris-wasm/wit/ferris.wit:321-520`; impl `FW/ferris-wasm/src/host/imports/data.rs:27-233` | n/a | 14/14: `list-docs`, `get-docs`, `write-doc`, `apply-ops`, `count-docs`, `aggregate-docs`, `next-name`, `rename-doc`, `set-docstatus`, `doctype-json`, `field-types`, `get-doctype`, `list-doctypes`, `call-method` | Host real vía `HostApi`; `DocStore` | `FW/ferris-wasm/tests/wit_parses.rs:779`; `data.rs:327` (posicional) | `Docs/apps/data.md`; `Docs/apps/wit.md` | `get-docs` cubre get simple y batch (decisión documentada en el WIT); `apply-ops` es la única transacción batch. |
| **F3** | WIT `schema`/`io`/`platform`/`descriptor` | **Implementado** | `ferris.wit:533-543` (schema), `:551-811` (io), `:815-966` (platform), `:970-1345` (descriptor); impl `src/host/imports/{schema,io,platform}.rs` | n/a | Superconjunto de Frappe: HTTP saliente, streams, UDP/raw/DNS, TLS, publish/notify, jobs/scheduler, PKI, procesos, config, permisos | Host real; `unsupported`/`permission-denied` tipados | `wit_parses.rs:910` (io/platform), `:1157` (datagramas/procesos), `:1416` (descriptor), `:1646` (WIT espejo byte a byte) | `Docs/apps/wit.md`; `Docs/apps/descriptor.md` | Límites: `schema` sólo declara (no altera/borra); no hay caché ni SMS; `descriptor` no expone `module` por DocType (agrupación multi-módulo). |
| **F4** | Contrato `Module` nativo | **Parcial** | `FC/ferris-api/src/module.rs:148-215`; composición `FW/ferris-server/src/router/modules.rs:20-55`; montaje `FC/ferris-api/src/router/routes.rs:74-124` | `files` (`FW/ferris-files/src/http.rs:547-600`, rutas + `openapi`), `print` (`http/mod.rs:111-161`), `report` (`http.rs:429-500`); `email` (`src/module.rs:15-26`) e `integrations` (`src/module.rs:14-25`) **sólo metadatos** | n/a | Registro por feature + switch (`modules.rs:20-55`); rutas de email montadas a mano (`router/build.rs:545-563`) | `FW/ferris-server/src/router/modules.rs` tests; `FC/ferris-api/tests/architecture.rs:10` | `Docs/arquitectura/modulos-nativos.md:3-7` vs `:213-219` | realtime/jobs/scheduler/website/script **no implementan** `Module`; email/integrations no aportan `routes()`/`openapi()` y se saltan el contrato. La docs dice «cada feature implementa el trait» y luego «no todo debe ser un módulo»: contradicción interna. |

---

### Notas por fila (matices que la tabla no admite)

**E1.** El motor arranca dentro del listener principal (`build.rs:605-646`) y
también existe un modo servidor autónomo con `/health` y `/stats`
(`server.rs:243-248`) que el despliegue unificado no monta. La autenticación de
sockets se resuelve por cookie de sesión (`handler/tests.rs:339-423`), y la
revocación cierra sockets (`server.rs:326-343`). El límite de 1 MiB es fijo
(`build.rs:612`). El fan-out SSE existe precisamente porque el Desk no tiene
cliente socket.io (`sse.rs:3-10`).

**E2.** El scheduler es un motor aparte (`ferris-scheduler`) con lease de líder
(`src/leader/lease.rs`), cron normalizado y persistencia. `platform.schedule`
arranca el scheduler perezosamente y falla si no puede arrancarlo
(`FW/ferris-wasm/src/host_impl/scheduler.rs:24-76`). No hay endpoint para
`enqueue` ni para ver el estado de un job; la única lectura es la tabla `jobs`
o el System Console (`/api/console/query`, sólo lectura). Un operador no puede
encolar un job desde la CLI.

**E3.** El flujo saliente crea una fila `Email Queue` y, al enviar, un
`Communication` con `reference_doctype = "Email Queue"` (`log.rs:184-191`). No
hay un parámetro `reference_doctype`/`reference_name` en `SendRequest`
(`router/email.rs:69-89`), así que no se puede enviar «desde un documento» como
en Frappe. El entrante sí crea `Communication` con `reference_doctype =
"Inbound Email"` (`src/inbound/store.rs:131-132`). El poller es IMAP, no POP3
(`src/imap/mod.rs:1-10`).

**E4.** La cadena es `Jinja → MiniJinja → fuente Typst → Typst → PDF/SVG/PNG/
HTML` (`Docs/guias/informes-e-impresion.md:179-196`). Los filtros son un set
cerrado (`engine/template/filters.rs`), no Jinja completo. El builder no existe
por decisión de producto (ADR 0014 / `AGENTS.md`), no por deuda.

**E5.** El aislamiento es real (BD, ficheros, Redis, plugins), pero **no hay
resolución por `X-Frappe-Site-Name`** ni sitio por defecto. `SiteManager::resolve_host`
existe y está probado (`FC/.../site/tests.rs:74-115`), pero el servidor de un
sitio no lo consulta por petición: la autoridad es la lista `allowed_hosts` del
proceso, que responde `421` a cualquier otro `Host`
(`FW/ferris-server/src/router/build.rs:104-128`). `--all-sites` levanta un
proceso por sitio y enruta por `Host` en L4 (`multi_site.rs:1-21`).

**E6.** La precedencia que sí existe es la de **config de app**:
`plugin.toml [config]` < `site_config.plugins.<app>` < `config.toml` de la
instancia (`Docs/configuracion/sites.md:187-195`). La de **sitio** no existe:
`common_site_config.json` sólo se escribe (`manager.rs:381-388`), y el propio
`SiteFile` no tiene `flatten`, así que una clave no declarada se ignora. La
precedencia entorno→sitio de Frappe está invertida porque `load` aplica
`DATABASE_URL`/`REDIS_URL` (`config/load.rs:90-108`) y después `apply_site`
sobrescribe esos valores (`site/mod.rs:661-683`). `Docs/configuracion/sites.md:159-162`
lo admite para `common_site_config.json`; **no** documenta la inversión de
entorno.

**E7.** La app Ferris es un componente WASM, no un paquete Python. El «hooks.py»
se sustituye por: `describe()` (WIT), `DocType Event`/`Server Script` (Rhai),
`Client Script` y `descriptor.method.overrides`. `modules.txt` no tiene
equivalente directo (el descriptor no lleva `module` por DocType, aunque
`schema.declare-doctype` acepta el `DoctypeMeta` completo). `patches.txt` se
sustituye por migraciones SQL generadas y `customizations/*.json` aplicadas en
`ferris migrate` (`migrate.rs:77-86`); no hay un patch de datos one-shot
declarado por la app. `public/` → `assets/` + `ui-asset`; `www/` →
`descriptor.website` + SPA; `templates/` no existe (los formatos de impresión
son filas de `Print Format`).

**E8.** El layout es `config/ferris.toml` + `apps/` + `sites/`; no hay `logs/`
(los logs van a stdout), `env/` (no hay Python), `Procfile` (no hay proceso
manager) ni `sites/assets/` (los assets del Desk viven en `dist/` y se sirven
desde el binario). `site_config.json` y `private/files` sí existen
(`FC/.../manager.rs:1-14`).

**E9.** Los assets del Desk se sirven con hash y `immutable`
(`desk.rs:80-103`); los de una app no. Los ficheros tienen ACL y URL firmada,
pero **no** hay ruta `/private/files/...` ni `/backups/...` como en Frappe: la
descarga privada es `GET /api/files/{id}` con sesión o `/files/{id}` firmado.
`ferris backup` sólo soporta SQLite (`backup.rs:6-13`) y escribe un directorio
con manifest y checksums.

**E10.** El Desk usa Vite 8 + Tailwind 4 + Bun 1.4.5 (`package.json:8-12,19-22`);
`/pkg` lo sirve un plugin de Vite en dev y se copia a `dist/pkg` en build
(`vite.config.ts`). Para apps no hay pipeline: `ui-asset` devuelve los bytes que
el guest tenga en `assets/` y el host sólo adivina el `content-type`
(`plugin_http.rs:160-179`). No hay `cache-control` ni hash. `ferris dev` vigila
sólo fuentes Rust/WIT/TOML (`dev/watch.rs:50-56`).

**E11/E12/E13.** El modelo es «un binario, roles por flag, servicios externos
(Postgres/Redis) por compose». No hay virtualenv, ni Node, ni Redis propio. El
multi-tenant por puerto de Frappe no aplica porque Ferris fija la versión por
sitio (copia del `.wasm`) y no comparte un proceso entre sitios. El despliegue
se delega en Docker/K8s; nginx/supervisor son documentación, no generación.

**E14.** La sesión es una cookie con `tower-sessions` sobre `tab_session_store`
(`FC/ferris-auth/src/login/session_store.rs:129-140`), con límite de 5 sesiones
por usuario (`login/config.rs:44,56`) y revocación. No hay caché pública ni
`frappe.cache`; Redis no se usa para sesiones ni para caché de aplicación, sólo
para la cola y el scheduler.

**E15.** No hay transporte SMS, ni DocType `SMS Log`, ni canal en
`io.notify`. El campo `in_sms_log` del modelo de logs es inerte.

**E16.** `Web Page` y `Web Form` son HTML/JS/CSS crudos con nonce CSP
(`pages.rs:1-45`); el formulario crea un documento y tiene límites por IP y por
sesión (`pages.rs:195-303`). El `Blog` existe como tipo en memoria y no está
cableado: no es una feature de producto.

**E17.** La cadena de overrides es explícita y con «super» vía
`data.call-method`; el host resuelve por app y falla si la app no override el
método (`FC/ferris-api/src/method.rs:280-303`). Las customizaciones (Custom
Field/Property Setter) se aplican en `ferris migrate`, no al arrancar
(`migrate.rs:77-86`).

**E18.** La matriz de features es explícita y verificable
(`host_features.rs:23-37`); el arranque falla si la config pide algo no
compilado (`gating.rs:1-60`). Eso es una fortaleza real. Lo que falta para
«batteries included» es la capa de operación, no los motores.

**F1.** La tabla de rutas es única y está dentro del CSRF
(`FC/ferris-api/src/router/routes.rs:22-124`). `/api/resource/{doctype}/list`
es `POST` (no `GET` con query), y `/api/single/{doctype}` cubre los Singles.
`/api/method/{method}` resuelve el `MethodRegistry`, no evalúa código.

**F2.** Los 14 métodos están implementados y el WIT está pineado por
`wit_parses.rs:779`; `get-docs` es posicional y `apply-ops` es la única
transacción batch. `doctype-json` devuelve la metadata efectiva (customizaciones
incluidas), no la declaración cruda.

**F3.** `io` es mucho más amplio que Frappe (HTTP saliente con política, TLS,
streams, UDP, raw, DNS, publish/notify). `platform` añade jobs, scheduler, PKI y
procesos. `descriptor` cubre la superficie de UI. Límites: `schema` es
write-only; no hay borrado/alteración de DocType desde el guest; no hay caché ni
SMS.

**F4.** El contrato es correcto y el test de arquitectura impide que
`ferris-api` dependa de una vertical (`FC/ferris-api/tests/architecture.rs:10`).
Pero no todas las verticales lo usan: `FilesModule`, `PrintModule` y
`ReportModule` montan rutas y OpenAPI; `EmailModule` e `IntegrationsModule` sólo
registran DocTypes/workspaces, y las rutas de email se montan a mano en
`ferris-server/src/router/build.rs:545-563`. `ferris-website`,
`ferris-realtime`, `ferris-jobs`, `ferris-scheduler` y `ferris-script` no
implementan `Module` en absoluto.

---

## Hallazgos críticos

### 1. `common_site_config.json` es un fichero muerto (E6) — crítico

`FC/ferris-core/src/site/manager.rs:381-388` sólo lo **crea** con
`{"redis_url": ...}`. No hay ninguna lectura: `SiteManager::get` lee únicamente
`site_config.json` (`manager.rs:251-255`). `grep -rn COMMON_CONFIG_FILE FW FC`
devuelve sólo la constante, el escritor y un test. Consecuencia: no hay
defaults de bench, no hay precedencia `common → site`, y un operador que edite
el fichero no cambia nada. La documentación lo admite
(`Docs/configuracion/sites.md:159-162`), lo cual evita una promesa falsa, pero
la feature de Frappe no existe.

### 2. La precedencia entorno→sitio está invertida (E6) — crítico

El loader aplica `DATABASE_URL`/`REDIS_URL` (`FW/ferris-cli/src/config/load.rs:90-108`)
y después `ferris serve --site` llama a `apply_site`, que reescribe
`config.database`, `config.redis.url`, `files`, `apps` e `i18n`
(`FW/ferris-cli/src/commands/site/mod.rs:656-683`; llamada en
`serve.rs:32-42`). En Frappe el entorno gana al site config
(`site_config.md:336`). En Ferris el site config gana al entorno. Un contenedor
que inyecte `DATABASE_URL` para apuntar a otra base **no** cambia la base de un
sitio.

### 3. `site_config.json` descarta claves arbitrarias (E6) — alto

`SiteFile` (`FC/ferris-core/src/site/config.rs:223-267`) es una lista cerrada de
campos y no tiene `#[serde(flatten)]` ni un mapa `extra`. `serde_json` ignora
las claves desconocidas por defecto. No hay `extra_config`/`conf_hook`
(`grep -rni 'extra_config|conf_hook' FW FC Docs → sin resultados`). Frappe
permite «cualquier clave» en `site_config.json` y `frappe.conf`; Ferris no.

### 4. El contrato `Module` se aplica a medias (F4) — alto

Sólo `files`, `print` y `report` implementan `routes()` + `openapi()`
(`FW/ferris-files/src/http.rs:547-600`, `FW/ferris-print/src/http/mod.rs:111-161`,
`FW/ferris-report/src/http.rs:429-500`). `email` e `integrations` implementan
`Module` pero sólo con `register_doctypes`/`register_workspaces`
(`FW/ferris-email/src/module.rs:15-26`,
`FW/ferris-integrations/src/module.rs:14-25`); sus rutas se montan a mano fuera
del contrato (`FW/ferris-server/src/router/build.rs:545-563`), con su propio
`require_csrf` repetido. `realtime`, `jobs`, `scheduler`, `website` y `script`
no implementan `Module`. La documentación afirma «Cada feature implementa el
trait `Module`» (`Docs/arquitectura/modulos-nativos.md:3-7`) y luego «No todo
debe ser un módulo» (`:213-219`): no puede ser ambas.

### 5. No hay API nativa de trabajos (E2) — alto

No existe `"/api/jobs"`, `"/api/queue"` ni comando `ferris jobs|queue`
(`grep -rn '"/api/jobs|"/api/queue'` en FW+FC sin resultados; `Commands` en
`FW/ferris-cli/src/commands/mod.rs:44-109` no tiene esa variante). La única API
pública es WIT (`platform.enqueue-job`/`platform.schedule`). Un operador no
puede encolar, inspeccionar ni cancelar un job desde HTTP o CLI; sólo consultar
la tabla `jobs` o el System Console. Frappe tiene `frappe.enqueue` y un panel
RQ en el Desk. La funcionalidad existe, la superficie operativa no.

### 6. Los assets de app no se empaquetan ni se cachean (E10) — alto

`FW/ferris-cli/src/commands/build.rs:117` sólo crea el directorio `assets/`; no
compila `.ts/.vue/.scss/...` ni genera hash. `plugin_ui_asset` devuelve los
bytes con `content-type` y **sin** `cache-control`
(`FW/ferris-server/src/router/plugin_http.rs:106-115`), a diferencia de
`/assets/*` del Desk (`desk.rs:80-103`). No hay `include_script`,
`bundled_asset` ni `frappe.require`. Una app debe traer su bundle ya compilado
y no puede cachearlo de forma inmutable.

### 7. SMS ausente y `in_sms_log` inerte (E15) — medio

No hay transporte, DocType ni canal (`FW/ferris-wasm/src/host_impl/notification.rs:20-67`).
`grep -rni 'twilio|sms'` sólo encuentra un fixture
(`FW/ferris-integrations/src/runtime/automation.rs:342`). El campo
`in_sms_log` (`FC/ferris-schema/src/registry/types.rs:160`) se serializa y no
se lee. Es una promesa de modelo sin implementación.

### 8. No hay caché de aplicación (E14) — medio

Redis sólo alimenta la cola/scheduler; las sesiones están en BD
(`FC/ferris-auth/src/login/session_store.rs:129-140`). No hay `frappe.cache` ni
un import WIT de caché. `grep 'pub struct Cache|cache_get'` en FW+FC no
devuelve nada. Las únicas cachés son privadas (metadatos, `User Permission`).

### 9. Resolución de sitio incompleta (E5) — medio

No hay `X-Frappe-Site-Name` (`grep -rni 'X-Frappe-Site-Name' FW FC` sin
resultados), ni sitio por defecto (`serve_default_site|default_site` sin
resultados), ni `bench use`. La resolución es: el proceso ya está atado a un
sitio y rechaza otros `Host` con `421` (`build.rs:104-128`), o el dispatcher L4
`--all-sites` elige por `Host` (`multi_site.rs:259-291`). Un cliente que sólo
pueda enviar `X-Frappe-Site-Name` no puede elegir sitio.

### 10. Directorios y procesos de bench ausentes (E8/E11/E13) — medio

`ferris init` crea `config/ferris.toml`, `apps/`, `sites/`
(`FW/ferris-cli/src/commands/init.rs:41-64`) y nada más. No hay `logs/`,
`env/`, `Procfile`, `config/redis_*.conf`, ni generación de nginx/supervisor
(`grep -rn 'Procfile' FW FC` sin resultados; nginx sólo aparece en
`Docs/operaciones/despliegue.md:206-226`). El despliegue se delega en
Docker/K8s (`deploy.rs:25-102`).

### 11. Documentación con afirmaciones que el código no sostiene — medio

- `Docs/configuracion/index.md:106` dice que `[realtime]` tiene «canal de
  Redis»; `RealtimeConfig` no tiene ese campo (`FW/ferris-realtime/src/server.rs:29-36`)
  y `Docs/configuracion/servicios.md:134-138` admite que `redis_channel` no se usa.
- `Docs/arquitectura/modulos-nativos.md:3-7` vs `:213-219`: contradicción sobre
  si toda feature es un `Module` (ver hallazgo 4).
- `FW/ferris-email/src/doctypes.rs:110` dice que el mailer registra un
  `Communication` «por cada entrega»; el registro real vive en
  `FW/ferris-server/src/background/email/log.rs:184-191`, no en el crate de
  email. Es correcto en el binario, pero el comentario del crate promete una
  responsabilidad que no tiene.
- `README.md:3` dice «17 crates»; `AGENTS.md` y `Docs/getting-started/estructura-proyecto.md:177`
  dicen 16 en FerrisFramework. Recuento real del workspace: 16 miembros.

### 12. Superficie pública muerta: `Blog`/`BlogPost` (E16) — bajo

`FW/ferris-website/src/website/blog.rs:1-15` y `lib.rs:15` exportan `Blog` y
`BlogPost` con almacén en memoria (`RwLock<HashMap>`); no hay DocType, ruta ni
consumidor en el servidor. La documentación dice «Blog: No»
(`paridad-frappe.md:99`). A nivel de producto el veredicto es correcto, pero el
crate publica una API que nadie cablea: es exactamente el caso que la consigna
pide no confundir con una feature.

### Negativos demostrados (grep)

Ejecutados sobre `FW/` y `FC/` (excluyendo `target/` y `node_modules/`):

| Patrón | Resultado |
|---|---|
| `X-Frappe-Site-Name` | sin resultados |
| `serve_default_site\|default_site` | sin resultados |
| `Procfile` | sin resultados |
| `"/api/jobs\|"/api/queue\|/api/scheduler` | sin resultados |
| `private/files` (como ruta HTTP) | sólo `site/mod.rs:625` y tests (layout, no ruta) |
| `"/backups\|/backups/` | sin resultados |
| `rollup\|webpack\|esbuild\|sass\|stylus\|less` (config de apps) | sin resultados |
| `twilio\|sms` | sólo fixture `automation.rs:342`; campo `in_sms_log` |
| `extra_config\|conf_hook` | sin resultados (ni código ni docs) |
| `socket.io` en `ferris-desk-web/src` y `package.json` | sin resultados |

---

## No verificado

- **No se ejecutó ningún test, build ni binario.** Todo el informe es lectura y
  `grep`; no se levantó Docker (`docker compose run …`), ni `cargo test`, ni
  `bun run build`, ni `ferris doctor`.
- **Árbol de trabajo con un cambio previo ajeno a esta auditoría.** `git status`
  muestra `M ferris-server/src/router/build.rs` (+54/−2): reencamina `/assets`,
  `/pkg` y `/health` fuera del stack de sesión. No lo produjo esta auditoría ni
  se tocó; las citas de `build.rs` corresponden al árbol de trabajo tal como
  estaba al leerlo. Ese cambio no altera las conclusiones E1/E5/E9 (sigue
  sirviendo el mismo `DeskAssets::serve`), pero conviene revisarlo antes de un
  PR.
- **No se ejecutó el dispatcher `--all-sites`** ni se comprobó el `421` en vivo,
  ni el handshake socket.io, ni la entrega SSE, ni la reconexión.
- **No se ejecutó el poller IMAP** contra un servidor real, ni el envío SMTP, ni
  la recepción de un mensaje con adjuntos.
- **No se renderizó un PDF** ni se probó Typst/MiniJinja en runtime; la
  evidencia es el test `http/tests.rs:92` (no ejecutado).
- **No se probó la precedencia de configuración en un despliegue real**; la
  inversión entorno→sitio se deduce del orden de llamadas
  (`load.rs` → `serve.rs:32-42` → `site/mod.rs:656-683`), no de una ejecución.
- **No se comprobó el estado de `Cargo.lock`/`bun.lock`** ni la matriz de
  features compilada; `host_features.rs` se leyó, no se ejecutó.
- **No se auditó el frontend** más allá de `plugin-routes.ts` y `vite.config.ts`;
  las vistas del Desk y sus pruebas quedan fuera del alcance E.
- Los números de línea corresponden al checkout leído el 2026-11-30; un cambio
  posterior los desplaza.
