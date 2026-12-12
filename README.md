# FerrisFramework

The public facade of Ferris: **17 crates** with the Desk, the pure Desk core, the
public CMS, the optional verticals, the WASM host, the server and the CLI.

It depends on [`FerrisCore`](https://github.com/OpenFerris/FerrisCore) (9 base
crates), which must sit in the sibling directory `../FerrisCore`:

```text
ferris/
├── FerrisCore/
└── FerrisFramework/
```

Together the two workspaces hold 26 crates; the count is published in
`FerrisDocs/project.json` and guarded by `make check-facts`.

## Build

Everything runs inside this repository's container; `compose.yaml` mounts
`../FerrisCore` at `/FerrisCore` so the Cargo paths resolve.

```bash
docker compose run --rm ferris make build   # Desk SPA + ferris + ferris-appd
docker compose run --rm ferris make test    # whole workspace, serialised
docker compose run --rm ferris make check   # desk + verticals + heavy crates
docker compose run --rm ferris make smoke   # init -> new -> dev -> hot reload -> process
```

`make` is the single entry point; `PROFILE=release` produces release binaries and
`make help` lists the rest (lint, desk-check, ci, clean). The individual checks
stay available: `make check` runs `cargo check --all-targets` and
`cargo check-cli`, and `make check-facts` verifies that the version, the crate
count and the toolchain pin agree across the two workspaces, the WIT contract and
the documentation site.

The image must use your UID/GID (when it is not 1000) so `target/` is writable:
on the host, `make image` builds `ferris-dev` with the checkout owner (or export
`USER_ID`/`GROUP_ID`). The Makefile refuses any run whose UID/GID differs from
the workspace owner; never build as root inside the container.

## Links

- Documentation: <https://openferris.github.io/FerrisDocs/>
- Site repository: <https://github.com/OpenFerris/FerrisDocs>
- Development rules: [`AGENTS.md`](AGENTS.md)
- Version policy: [`VERSIONING.md`](VERSIONING.md)
- Frappe parity and declared gaps: [`FerrisDocs — Parity`](https://openferris.github.io/FerrisDocs/referencia/paridad-frappe/)
- Architecture decisions: [`FerrisDocs — Decisions`](https://openferris.github.io/FerrisDocs/arquitectura/decisiones/)
- Rhai scripts and Client Script: [`FerrisDocs — Scripts`](https://openferris.github.io/FerrisDocs/guias/scripts/)
- Minimal native surfaces (portal, print, email): [`FerrisDocs — Public site`](https://openferris.github.io/FerrisDocs/guias/sitio-publico/)

## Branches

`develop` is the integration branch (the default) and `master` is production.
Working PRs target `develop`; `release/*` and `hotfix/*` are the only branches
merged into `master`.
