#!/usr/bin/env python3
"""Check the facts the three repositories publish about themselves.

The audit found the release version, the crate count and the toolchain pin
written by hand in the two `Cargo.toml`s, the WIT contract, `project.json` and
both `AGENTS.md`s, with no guard: they had already drifted (`0.4.0` in the docs,
`0.4.5` in code; 25 crates published, 26 in the workspaces; 1.98.1 in Core,
1.100.0 everywhere else).

This script is the missing guard. It is deliberately dependency-free (Python 3
stdlib only) so it runs on the host as well as in the container.

Usage:
    python3 scripts/check-contract-facts.py            # check, exit 1 on drift
    python3 scripts/check-contract-facts.py --write     # rewrite the generated values

It expects the sibling checkouts (`../FerrisCore`, `../FerrisDocs`); when one is
missing it checks what it can and says which facts it skipped.
"""

from __future__ import annotations

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FRAMEWORK = ROOT
CORE = ROOT.parent / "FerrisCore"
DOCS = ROOT.parent / "FerrisDocs"

errors: list[str] = []
checked: list[str] = []


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf-8")


def fail(message: str) -> None:
    errors.append(message)


def workspace_version(repo: pathlib.Path) -> str | None:
    text = read(repo / "Cargo.toml")
    match = re.search(r'^\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"', text, re.M)
    return match.group(1) if match else None


def members(repo: pathlib.Path) -> list[str]:
    text = read(repo / "Cargo.toml")
    block = re.search(r"^members\s*=\s*\[([\s\S]*?)\]", text, re.M)
    if not block:
        return []
    return re.findall(r'"([^"]+)"', block.group(1))


def toolchain(repo: pathlib.Path) -> str | None:
    path = repo / "rust-toolchain.toml"
    if not path.is_file():
        return None
    match = re.search(r'^channel\s*=\s*"([^"]+)"', read(path), re.M)
    return match.group(1) if match else None


def wit_version(repo: pathlib.Path) -> str | None:
    path = repo / "ferris-wasm" / "wit" / "ferris.wit"
    if not path.is_file():
        return None
    match = re.search(r"@(\d+\.\d+\.\d+)", read(path))
    return match.group(1) if match else None


def main() -> int:
    write = "--write" in sys.argv

    fw_version = workspace_version(FRAMEWORK)
    checked.append("framework version")
    if not fw_version:
        fail("FerrisFramework/Cargo.toml has no [workspace.package] version")
        return 1

    if CORE.is_dir():
        core_version = workspace_version(CORE)
        checked.append("core version")
        if core_version != fw_version:
            fail(
                f"version drift: FerrisFramework={fw_version} FerrisCore={core_version}. "
                "Both workspaces share one number (VERSIONING.md)."
            )
    else:
        print("skip: no ../FerrisCore checkout", file=sys.stderr)

    fw_wit = wit_version(FRAMEWORK)
    checked.append("framework WIT version")
    if fw_wit != fw_version:
        fail(f"WIT drift: ferris.wit={fw_wit} workspace={fw_version}")

    # The contract copy lives only in FerrisFramework (`ferris-wasm/wit` and the
    # `test/` fixture); Core consumes it, it does not publish one.

    fw_toolchain = toolchain(FRAMEWORK)
    checked.append("toolchain pin")
    if CORE.is_dir():
        core_toolchain = toolchain(CORE)
        if core_toolchain != fw_toolchain:
            fail(
                f"toolchain drift: FerrisFramework={fw_toolchain} FerrisCore={core_toolchain}. "
                "One pin, or the two checkouts compile with different compilers."
            )

    total_crates = len(members(FRAMEWORK)) + (len(members(CORE)) if CORE.is_dir() else 0)
    checked.append("crate count")

    if DOCS.is_dir():
        project = json.loads(read(DOCS / "project.json"))
        checked.append("project.json version")
        if project.get("version") != fw_version:
            if write:
                project["version"] = fw_version
                (DOCS / "project.json").write_text(
                    json.dumps(project, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
                )
            else:
                fail(
                    f"project.json version {project.get('version')} != workspace {fw_version}"
                )
        checked.append("project.json crates")
        if project.get("crates") != total_crates:
            if write:
                project["crates"] = total_crates
                (DOCS / "project.json").write_text(
                    json.dumps(project, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
                )
            else:
                fail(
                    f"project.json says {project.get('crates')} crates; the workspaces have "
                    f"{total_crates} ({len(members(FRAMEWORK))} + "
                    f"{len(members(CORE)) if CORE.is_dir() else '?'})"
                )
        checked.append("project.json toolchain")
        if project.get("toolchain") != fw_toolchain:
            if write:
                project["toolchain"] = fw_toolchain
                (DOCS / "project.json").write_text(
                    json.dumps(project, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
                )
            else:
                fail(
                    f"project.json toolchain {project.get('toolchain')} != pin {fw_toolchain}"
                )
    else:
        print("skip: no ../FerrisDocs checkout", file=sys.stderr)

    # The two AGENTS.md files state the same facts in prose. A stale sentence is
    # how the docs drifted last time, so the check looks for the exact literals.
    for path, expected in (
        (FRAMEWORK / "AGENTS.md", fw_version),
        (CORE / "AGENTS.md", fw_version) if CORE.is_dir() else None,
    ):
        if path is None:
            continue
        text = read(path)
        for stale in re.findall(r"version\s+\*\*(\d+\.\d+\.\d+)\*\*", text):
            if stale != expected:
                fail(f"{path.name} says version {stale}, workspace is {expected}")
        for stale in re.findall(r"Rust\s+\*\*(\d+\.\d+\.\d+)\*\*", text):
            if stale != fw_toolchain:
                fail(f"{path.name} says Rust {stale}, the pin is {fw_toolchain}")

    # The docs restate the WIT version in prose and code samples. A literal that
    # does not match is the drift the audit found (pages said 0.4.0 while the
    # contract was 0.4.5); the frozen 0.2 archive is excluded on purpose.
    if DOCS.is_dir():
        checked.append("docs WIT literals")
        wrong: list[str] = []
        for page in (DOCS / "src" / "content" / "docs").rglob("*"):
            if page.suffix not in (".md", ".mdx"):
                continue
            rel = page.relative_to(DOCS / "src" / "content" / "docs")
            if rel.parts and rel.parts[0] == "0.2":
                continue
            text = read(page)
            for found in re.findall(r"ferris:framework(?:/[a-z-]+)?@(\d+\.\d+\.\d+)", text):
                if found != fw_version:
                    wrong.append(f"{rel}: {found}")
        if wrong:
            fail(
                "docs WIT literals drift from the workspace version "
                f"{fw_version}: " + "; ".join(wrong[:5])
            )

    print("checked:", ", ".join(checked))
    if errors:
        print(f"\n{len(errors)} drift(s):", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1
    print("ok: the published facts agree with the code")
    return 0


if __name__ == "__main__":
    sys.exit(main())
