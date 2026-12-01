# syntax=docker/dockerfile:1.7
#
# Ferris development environment.
#
# The image is the contract: Rust, Bun, the WebAssembly targets and the
# component tooling are installed here, so a checkout builds the same way on
# Linux, macOS or Windows (with Docker) without touching the host toolchain.
#
# Build:
#   docker build -t ferris-dev .
#   docker compose run --rm ferris bash
#
# Everything runs as an unprivileged user; the repository is mounted at
# /workspace by compose, not copied into the image.

# Every base image is pinned by tag *and* digest (DX-17): the tag documents the
# intent, the digest is what makes two builds a year apart produce the same
# image. The digests are the OCI image index of each tag, so amd64 and arm64
# both resolve. Bump the tag and the digest together.
FROM docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS bun

FROM rust:1.100.0-bookworm@sha256:75d26c23c24cc6ea1cdabf0714a6bff8fd7bf3248716043fd7ae86dac7f41b94

ARG USER_NAME=ferris
ARG USER_ID=1000
ARG GROUP_ID=1000

ENV DEBIAN_FRONTEND=noninteractive \
    CARGO_TERM_COLOR=always \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:/usr/local/bin:$PATH

# Build essentials plus the small system libraries the workspace links
# against. TLS is rustls in the application crates; libssl-dev is only for the
# developer tools (cargo-leptos) and does not change the server's TLS stack.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        curl \
        git \
        libsqlite3-dev \
        libssl-dev \
        pkg-config \
        sqlite3 \
    && rm -rf /var/lib/apt/lists/*

# Bun is the one JavaScript runtime and package manager: it builds and tests
# the Desk, runs the audit scripts and provides `bunx` for the Tailwind CLI.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -sf /usr/local/bin/bun /usr/local/bin/bunx

# The three targets the repository uses: the Desk's browser bundle, the app
# component target and the WASI 0.3 probe/template target. rust-toolchain.toml
# pins the same versions for editors.
RUN rustup target add wasm32-unknown-unknown wasm32-wasip2 wasm32-wasip3

# `wasm-bindgen` must match the crate version in Cargo.lock (0.2.130). The other
# two are the tools the CLI invokes for the desktop/component workflow, pinned to
# an exact version (DX-17) so a rebuild months later does not silently pick a new
# cargo-leptos/wasm-tools: `--locked` only freezes each tool's own dependency
# graph, it does not choose the version of the tool itself.
#   - cargo-leptos 0.3.12 (crates.io)
#   - wasm-tools 1.263.0 (crates.io; the version the dev image already had)
RUN cargo install wasm-bindgen-cli --version 0.2.130 --locked \
    && cargo install cargo-leptos --version 0.3.12 --locked \
    && cargo install wasm-tools --version 1.263.0 --locked

# Keep the uid/gid configurable so bind-mounted files stay owned by the host
# user on Linux. `--build-arg USER_ID=$(id -u) --build-arg GROUP_ID=$(id -g)`.
RUN groupadd -g "${GROUP_ID}" "${USER_NAME}" 2>/dev/null || true \
    && useradd --create-home --uid "${USER_ID}" --gid "${GROUP_ID}" \
        --shell /bin/bash "${USER_NAME}" \
    && mkdir -p /workspace \
    && chown -R "${USER_ID}:${GROUP_ID}" /workspace \
    # Cargo writes the registry cache while building the workspace. The tools
    # above are installed as root, so hand the cache to the unprivileged user.
    && chown -R "${USER_ID}:${GROUP_ID}" /usr/local/cargo

USER ${USER_NAME}
WORKDIR /workspace

# Interactive by default; compose overrides it for `cargo`, `ferris`, etc.
CMD ["bash"]
