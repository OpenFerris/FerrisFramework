# FerrisFramework

Fachada pública de Ferris: **17 crates** con el Desk, el núcleo puro del Desk,
el CMS público, las verticales
opcionales, el host WASM, el servidor y la CLI.

Depende de [`FerrisCore`](https://github.com/OpenFerris/FerrisCore) (9 crates
base), que debe estar en el directorio hermano `../FerrisCore`:

```text
ferris/
├── FerrisCore/
└── FerrisFramework/
```

## Compilar

Todo se ejecuta dentro del contenedor de este repositorio; `compose.yaml` monta
`../FerrisCore` en `/FerrisCore` para que las rutas Cargo resuelvan.

```bash
docker compose run --rm ferris make build   # Desk SPA + ferris + ferris-appd
docker compose run --rm ferris make test    # workspace completo, en serie
docker compose run --rm ferris make check   # desk + verticales + crates pesadas
docker compose run --rm ferris make smoke   # init -> new -> dev -> hot reload -> proceso
```

`make` es la entrada única; `PROFILE=release` produce binarios de release y
`make help` lista el resto (lint, desk-check, ci, clean). Los checks sueltos
siguen disponibles: `make check` ejecuta `cargo check --all-targets` y
`cargo check-cli`.

La imagen debe usar tu UID/GID (si no es 1000) para que `target/` sea
escribible: en el host, `make image` construye `ferris-dev` con el dueño del
checkout (o exporta `USER_ID`/`GROUP_ID`). El Makefile rechaza cualquier
ejecución con un UID/GID distinto del dueño del workspace; nunca compiles como
root dentro del contenedor.

## Enlaces

- Documentación: <https://openferris.github.io/FerrisDocs/>
- Repositorio del sitio: <https://github.com/OpenFerris/FerrisDocs>
- Reglas de desarrollo: [`AGENTS.md`](AGENTS.md)
- Política de versiones: [`VERSIONING.md`](VERSIONING.md)
- Paridad con Frappe y gap declarado: [`FerrisDocs — Paridad`](https://openferris.github.io/FerrisDocs/referencia/paridad-frappe/)
- Decisiones de arquitectura: [`FerrisDocs — Decisiones`](https://openferris.github.io/FerrisDocs/arquitectura/decisiones/)
- Scripts Rhai y Client Script: [`FerrisDocs — Scripts`](https://openferris.github.io/FerrisDocs/guias/scripts/)
- Superficies nativas mínimas (portal, print, email): [`FerrisDocs — Sitio público`](https://openferris.github.io/FerrisDocs/guias/sitio-publico/)

## Ramas

`develop` es la integración (rama por defecto) y `master` es producción. Los
PR de trabajo van contra `develop`; `release/*` y `hotfix/*` son las únicas
ramas que se fusionan en `master`.
