#!/usr/bin/env python3
"""Seal the NEURO-SPECTRA Android artifact.

Runs at the end of build-and-bundle-apk.yml, after Gradle has produced an APK.
It writes the two files the web layer actually reads:

    public/releases/neuro-spectra-v34.0.0.apk   the binary itself
    public/releases/apk-integrity.json          SHA-256 + provenance metadata

and refuses to emit anything that fails validation, so the download button can
trust the manifest without re-deriving its own ground truth.

Usage:
    seal_apk.py --apk <path> [--tag <tag>] [--source actions|skeleton] [--out public/releases]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import struct
import sys
import time
import zipfile
from pathlib import Path

APK_NAME = "neuro-spectra-v34.0.0.apk"
INTEGRITY_NAME = "apk-integrity.json"
VERSION_NAME = "34.0.0-polyglot"
VERSION_CODE = 34000
REQUIRED_ENTRIES = ("AndroidManifest.xml", "classes.dex", "resources.arsc")


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_apk(path: Path, allow_skeleton: bool) -> dict:
    """Return structural facts about the APK, raising on anything unusable."""
    if not path.is_file():
        raise SystemExit(f"seal_apk: no such file: {path}")
    size = path.stat().st_size
    if size < 1024:
        raise SystemExit(f"seal_apk: suspiciously small artifact ({size} bytes)")

    with path.open("rb") as fh:
        if fh.read(2) != b"PK":
            raise SystemExit("seal_apk: not a ZIP container")

    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        bad = zf.testzip()
        if bad is not None:
            raise SystemExit(f"seal_apk: corrupt ZIP entry: {bad}")
        missing = [e for e in REQUIRED_ENTRIES if e not in names]
        if missing and not allow_skeleton:
            raise SystemExit(f"seal_apk: not an installable APK, missing {missing}")
        facts = {
            "entries": len(names),
            "containsClassesDex": "classes.dex" in names,
            "containsManifest": "AndroidManifest.xml" in names,
            "containsResources": "resources.arsc" in names,
            "containsWebAssets": any(n.startswith("assets/public/") for n in names),
            "dexCount": len([n for n in names if n.startswith("classes") and n.endswith(".dex")]),
            "sample": sorted(names)[:24],
        }
    facts["bytes"] = size
    return facts


def read_manifest_names(path: Path) -> list[str]:
    with zipfile.ZipFile(path) as zf:
        return zf.namelist()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apk", required=True)
    parser.add_argument("--tag", default=os.environ.get("GITHUB_REF_NAME", "v34.0.0-neuro-spectra"))
    parser.add_argument("--source", default="actions", choices=["actions", "skeleton"])
    parser.add_argument("--out", default="public/releases")
    parser.add_argument("--allow-skeleton", action="store_true")
    args = parser.parse_args()

    src = Path(args.apk)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    allow_skeleton = args.allow_skeleton or args.source == "skeleton"
    facts = validate_apk(src, allow_skeleton)
    digest = sha256_of(src)

    target = out_dir / APK_NAME
    if src.resolve() != target.resolve():
        shutil.copyfile(src, target)

    manifest = {
        "schema": "neuro-spectra.apk.integrity/v2",
        "file": APK_NAME,
        "sha256": digest,
        "bytes": facts["bytes"],
        "versionName": VERSION_NAME,
        "versionCode": VERSION_CODE,
        "packageId": "com.neurospectra.clinical",
        "tag": args.tag,
        "source": args.source,
        "provenance": "signed-actions-build" if args.source == "actions" else "skeleton-package",
        "commit": os.environ.get("GITHUB_SHA"),
        "runId": os.environ.get("GITHUB_RUN_ID"),
        "runUrl": (
            f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/"
            f"{os.environ.get('GITHUB_REPOSITORY', '')}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
            if os.environ.get("GITHUB_RUN_ID")
            else None
        ),
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "structure": {k: v for k, v in facts.items() if k != "sample"},
        "entries": facts["sample"],
        "requiresWebAssets": not facts["containsWebAssets"],
    }

    (out_dir / INTEGRITY_NAME).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    print(f"sealed {target} ({facts['bytes']} bytes)")
    print(f"sha256 {digest}")
    print(f"entries {facts['entries']} · dex {facts['dexCount']} · manifest {facts['containsManifest']}")
    print(f"manifest {out_dir / INTEGRITY_NAME}")

    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a", encoding="utf-8") as fh:
            fh.write(f"sha={digest}\n")
            fh.write(f"size={facts['bytes']}\n")
            fh.write(f"tag={args.tag}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
