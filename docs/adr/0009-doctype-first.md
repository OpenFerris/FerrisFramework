# ADR 0009 — DocType-first para ajustes y preferencias

- Estado: aceptado
- Fecha: 2026-11-28
- Relacionado: ADR 0002, ADR 0003, ADR 0008

## Contexto

El Desk acumuló superficies propias para datos que ya eran documentos: el
editor de `User Permission` repetía la tabla del DocType, y el tema, el orden
del sidebar y el layout móvil vivían solo en `localStorage`. Eso deja dos
fuentes de verdad, dos validaciones y datos que no siguen al usuario entre
dispositivos.

## Decisión

El DocType es la fuente de verdad y su formulario genérico es el editor por
defecto. Una pantalla dedicada solo se justifica cuando aporta una operación
que el formulario no puede dar (previsualizar una plantilla, pintar una matriz
de permisos, ejecutar un runner) y siempre lee y escribe el mismo documento.

- **Preferencias de usuario** son campos de `User`: `theme`,
  `sidebar_preferences`, `mobile_preferences`, `view_preferences`,
  `search_preferences` y `tree_preferences`. El formulario de `User` las
  muestra en la pestaña Preferences. `GET/PUT /api/auth/preferences` es el
  camino de autoservicio para el usuario firmado; solo toca esas columnas.
- **`localStorage` es cache de arranque**, no almacenamiento canónico. Permite
  pintar el tema y el sidebar antes de que responda la red y sobrevivir a un
  backend caído; la siguiente lectura del servidor reconcilia.
- **`User Permission`** se gestiona en su lista y su formulario. Ajustes →
  Permisos enlaza a ellos en lugar de mantener un editor paralelo. Los hooks del
  DocType siguen refrescando la instantánea que aplica el motor.
- Un DocType nuevo que necesite UI propia empieza por su formulario y su lista;
  la pantalla dedicada se añade después, si hace falta.

## Consecuencias

- Una sola validación y un solo camino de escritura por dato; los permisos, los
  hooks y el historial de versiones se aplican también a las preferencias.
- El usuario conserva tema, sidebar y layout al cambiar de navegador; el
  `localStorage` solo acelera el primer paint.
- Las páginas dedicadas que quedan (constructor de DocTypes, previsualización de
  impresión, matriz de DocPerm, seguridad de cuenta) se justifican por la
  operación que añaden, no por almacenar datos propios.
- Los campos JSON de preferencias tienen forma opaca para el servidor: la UI
  valida su esquema y el servidor garantiza que sean objetos y su tamaño.
- Los campos `read_only` y virtuales son valores calculados o de telemetría
  (último login, contadores, flags de verificación): no cuentan como ediciones
  en el historial y no se restauran desde un snapshot. La telemetría de login se
  escribe con un `UPDATE` atómico, no con una escritura versionada.
