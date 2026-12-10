"""Replace the old embedded LibRaw build with the bundled VinPhoto FlashRaw worker."""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import re

LEGACY = "4b6641f2a234abf6508eab484eb6146c842b405d903e807ea82ca45d02bd9e5d"
GZIP_BASE64 = re.compile(r"H4sI[A-Za-z0-9+/=]{1000,}")
WASM_BASE64 = re.compile(r"AGFzbQ[A-Za-z0-9+/=]{1000,}")
TRAIL_PREFIX = re.compile(r'^self\.__wasmURLs=\{"libraw-D4wDLhI-\.wasm":"data:application/wasm;base64,[A-Za-z0-9+/=]+"\};\s*')
DENOISE_WORKER = re.compile(r'(const VinPhotoCurrentRawSource=)"(?:[^"\\]|\\.)*";')


def has_legacy(script):
    return any(
        hashlib.sha256(base64.b64decode(m[0])).hexdigest() == LEGACY
        for m in WASM_BASE64.finditer(script)
    )


def upgrade_module(module, html, replacement):
    changed = 0

    def rewrite(match):
        nonlocal changed
        try:
            script = gzip.decompress(base64.b64decode(match[0])).decode("utf-8")
        except (ValueError, EOFError, OSError):
            return match[0]
        if not has_legacy(script):
            return match[0]

        if module == "denoise":
            script, count = DENOISE_WORKER.subn(
                lambda entry: entry[1] + json.dumps(replacement) + ";", script
            )
            if count != 1:
                raise ValueError("Cannot locate the Sony RAW path")
        elif re.match(r"\(function\(\)\{async function", TRAIL_PREFIX.sub("", script)):
            # The dedicated RAW worker uses the VinPhoto message contract.
            # The other worker handles TIFF/JPEG/PNG.
            script = replacement
        else:
            script, count = TRAIL_PREFIX.subn("", script)
            if count != 1 or "createImageBitmap" not in script:
                raise ValueError("Cannot identify the VinTrail raster worker")
        if has_legacy(script):
            raise ValueError("The old LibRaw binary remains embedded")
        changed += 1
        return base64.b64encode(gzip.compress(script.encode(), mtime=0)).decode("ascii")

    result = GZIP_BASE64.sub(rewrite, html)
    expected = {"denoise": 1, "trail": 2, "hdr": 0}[module]
    if changed != expected:
        raise ValueError(f"{module}: expected {expected} replacements, got {changed}")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("legacy_modules", type=Path)
    parser.add_argument("bundled_worker", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    replacement = args.bundled_worker.read_text(encoding="utf-8")
    if "AGFzbQ" not in replacement or has_legacy(replacement):
        raise ValueError("The bundled replacement must embed the new decoder")
    args.output.mkdir(parents=True, exist_ok=True)
    for name in ("denoise", "trail", "hdr"):
        module = f"{name}.html"
        original = (args.legacy_modules / module).read_bytes().decode("utf-8")
        (args.output / module).write_bytes(upgrade_module(name, original, replacement).encode())


if __name__ == "__main__":
    main()
