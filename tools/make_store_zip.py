#!/usr/bin/env python3
"""Build the Chrome Web Store ZIP (runtime files only).

Includes manifest.json, src/, icons/, and _locales/. Excludes tests, docs (images only),
store assets, and tools. The output name follows the manifest version.
"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INCLUDE = ["manifest.json", "src", "icons", "_locales"]


def main() -> int:
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    out = ROOT / "dist" / f"muse-notify-{version}.zip"
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item in INCLUDE:
            path = ROOT / item
            if path.is_file():
                archive.write(path, item)
                continue
            if not path.is_dir():
                print(f"missing: {item}", file=sys.stderr)
                return 1
            for file in sorted(path.rglob("*")):
                if file.is_file():
                    archive.write(file, file.relative_to(ROOT).as_posix())
    print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
