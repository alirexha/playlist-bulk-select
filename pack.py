#!/usr/bin/env python3
"""Builds the two release files from extension/ into dist/:

    dist/playlist-bulk-select-<version>.xpi   for Firefox-based browsers
    dist/playlist-bulk-select-<version>.zip   for Chromium-based browsers

Both hold the same files. Entries are sorted, stored without compression and carry a fixed
date, so the same source always gives the same bytes. Needs Python 3.8 or newer, nothing else.
"""
import hashlib
import json
import pathlib
import zipfile

NAME = "playlist-bulk-select"
ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT / "extension"
DATE = (2026, 1, 1, 0, 0, 0)


def build(out, files):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for path in files:
            entry = zipfile.ZipInfo(path.relative_to(SRC).as_posix(), DATE)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, path.read_bytes())
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        assert z.namelist() == [p.relative_to(SRC).as_posix() for p in files]
    print(hashlib.sha256(out.read_bytes()).hexdigest(), out.relative_to(ROOT).as_posix())


def main():
    version = json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))["version"]
    files = sorted((p for p in SRC.rglob("*") if p.is_file()), key=lambda p: p.relative_to(SRC).as_posix())
    (ROOT / "dist").mkdir(exist_ok=True)
    for kind in ("xpi", "zip"):
        build(ROOT / "dist" / f"{NAME}-{version}.{kind}", files)


if __name__ == "__main__":
    main()
