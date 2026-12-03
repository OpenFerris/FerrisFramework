# Identidad de servicio de una app — contrato

**Estado:** implementado (2026-12-02), contrato `ferris:framework@0.4.0`.
**Alcance:** `plugin.toml`, `grants.toml`, `ferris app install`, boot de
`serve`/`dev`/`migrate`, lifecycle hooks y jobs (`jobs.enqueue`, cron,
`handle-job`).

---

## 1. Principio

Una app no es una persona y no puede autoconcederse la identidad con la que
trabaja en segundo plano. El modelo tiene tres piezas separadas:

| Pieza | Dónde vive | Qué significa |
|---|---|---|
| **Petición** | `plugin.toml` → `service_roles = ["…"]` | los roles que la app necesita para sus jobs |
| **Aprobación** | `grants.toml` → `service_roles = ["…"]` | los roles que el operador concede |
| **Principal** | `User { id: "app:<name>", roles: <aprobados> }` | la identidad efectiva, `UserType::SystemUser` |

`grants.toml` es la única fuente de verdad en runtime. La app no puede
autoconcederse nada: si pide un rol que no está aprobado, el boot y la
instalación fallan nombrando app y rol.

No hay `System Manager` implícito. Un `app:<name>` sin roles aprobados es un
`SystemUser` con lista vacía: el motor lo deniega por defecto, exactamente como
a cualquier principal sin `DocPerm`.

## 2. Archivos

```toml
# plugin.toml (paquete / catálogo)
name = "crm"
version = "1.0.0"
service_roles = ["Sales User", "Support"]
```

```toml
# grants.toml (aprobación del operador)
service_roles = ["Sales User"]
```

- El campo es aditivo y opcional: un `plugin.toml`/`grants.toml` anterior sigue
  parseando con lista vacía.
- Los bytes canónicos firmados sólo incluyen `service_roles` cuando la lista no
  está vacía, así que una app sin roles conserva su firma anterior.
- `ferris app install --grant-role <ROL>` (repetible) escribe la aprobación;
  `--yes` aprueba todo lo solicitado. Un rol pedido y no aprobado **aborta** el
  install (no se degrada en silencio).
- `ferris app list` muestra los roles aprobados de cada app.

El manifiesto viaja también en el mundo (`world/plugin.toml`), porque un site
sólo copia la plantilla `world/`; sin esa copia el boot no podría validar la
petición. `ferris site install-app` copia el manifiesto del catálogo a la
instancia si falta (apps instaladas antes de este contrato).

## 3. Resolución en boot

`PluginStore::bind_service_user(app)` lee, en el mundo de la app:

1. `plugin.toml` (o el manifiesto junto a un directorio `world/`) →
   `service_roles` solicitados.
2. `grants.toml` → `service_roles` aprobados.
3. Cada rol solicitado debe estar aprobado; si no,
   `TrustError::ServiceRoleNotApproved { app, role }`.

El resultado se guarda en el registro y se expone como
`PluginStore::service_user(app) -> Option<User>`. El boot
(`plugin_boot::bootstrap`), `plugin_boot::load` (`dev`) y la validación de
lifecycle ejecutan el mismo camino.

## 4. Jobs

| Origen | `created_by` | Identidad dentro del job |
|---|---|---|
| Petición autenticada (`jobs.enqueue`/`enqueue-id`) | `user.id` ambiental | ese usuario |
| Petición anónima / sin usuario | `app:<name>` | principal de servicio |
| Cron de app (`jobs.schedule`, tag `plugin:<app>`) | `app:<name>` | principal de servicio |
| Cron de framework/integración | `None` | anónimo (default-deny) |

- `Job.created_by` viaja en la fila y el worker lo entrega como
  `JobContext.user_id`.
- `PluginJobHandler::handle` resuelve ese id: un usuario real se lee de `User`;
  `app:<name>` usa el principal registrado; un id desconocido se convierte en un
  `User` sintético con el mismo id y **roles vacíos**, y el motor decide.
- El guest **no tiene parámetro** para elegir el principal. No puede actuar como
  un usuario arbitrario.
- `platform.current-user` devuelve el principal activo del job y
  `data.*`/`platform.can` lo usan.
- `platform.can` ya no sustituye `None` por `User::guest()`: un `None` es
  anónimo y default-deny, igual que en `data.get`. Para una fila concreta `can`
  llama a la misma autorización del motor (`DocumentEngine::get_for`, con
  shares, `Deny` explícito y `User Permission`); para el DocType sin fila usa la
  misma `check_permission` que el motor.

## 5. Lifecycle

`app install`, `app migrate` y `app uninstall` (catálogo y site) se ejecutan
explícitamente como:

```text
User { id: "site-operator", roles: ["System Manager"], user_type: SystemUser }
```

Es el operador que lanzó el comando, no el principal de servicio de la app. Se
pasa a `lifecycle_hook_for(..., Some(operator))`, por lo que `platform.current-user`
lo ve y `data.write`/`data.apply` funcionan con sus permisos. Cada acción emite
`AuditEvent::AppLifecycle { app, action, principal: "site-operator" }`; cuando
hay base de datos de site también se escribe la fila `Activity Log`.

## 6. Límites deliberados

- No hay migración de bases existentes: una app sin `plugin.toml` en el mundo
  pide cero roles y conserva los aprobados que tenga en `grants.toml`.
- Aprobar un rol es una decisión de operador; una app instalada antes del
  contrato no obtiene roles por el mero hecho de actualizar el binario.
- El rol no amplía capabilities ni la allow-list HTTP: son ejes independientes.
