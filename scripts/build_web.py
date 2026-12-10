"""Assemble the browser app and pinned metadata dependency."""
import argparse
import base64
import gzip
import hashlib
import io
import json
import shutil
import tarfile
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
EXIFTOOL = ROOT / "third-party" / "exiftool"
MODULES = ("denoise", "trail", "hdr")
NPM_PACKAGE = "https://registry.npmjs.org/@colorhythm/exiftool-wasm/-/exiftool-wasm-1.0.11.tgz"


def inject_script(html, script):
    if html.count("</body>") != 1:
        raise ValueError("Expected one closing body tag")
    return html.replace("</body>", "<script>" + script.replace("</script", r"<\/script") + "</script></body>")


def build_web(output, modules, exiftool_package=None, android=False):
    output.mkdir(parents=True, exist_ok=True)
    template = (ROOT / "web" / "index.html").read_bytes().decode("utf-8")
    android_dir = ROOT / "android"
    if android:
        bridge = (android_dir / "android-bridge.js").read_bytes().decode("utf-8")
        startup = (android_dir / "android-startup.js").read_bytes().decode("utf-8")
    for module in MODULES:
        source = (modules / f"{module}.html").read_bytes()
        if android:
            source = inject_script(source.decode("utf-8"), bridge).encode("utf-8")
        packed = base64.b64encode(gzip.compress(source, compresslevel=9, mtime=0)).decode("ascii")
        tag = f'<script type="application/octet-stream" id="asset-{module}">{packed}</script>'
        marker = f"<!-- VINPHOTO_MODULE:{module} -->"
        if template.count(marker) != 1:
            raise ValueError(f"Missing or duplicate marker for {module}")
        template = template.replace(marker, tag)
    if android:
        template = inject_script(template, bridge + "\n" + startup)
    (output / "index.html").write_bytes(template.encode("utf-8"))
    notices = ROOT / "third-party" / "redistribution"
    if notices.is_dir():
        shutil.copytree(notices, output / "third-party", dirs_exist_ok=True)

    web_tools = output / "photo-tools"
    web_tools.mkdir(exist_ok=True)
    for source in sorted((ROOT / "web" / "photo-tools").iterdir()):
        if source.suffix in {".js", ".css"}:
            shutil.copyfile(source, web_tools / source.name)
    vendor = web_tools / "exiftool"
    vendor.mkdir(exist_ok=True)
    shutil.copytree(EXIFTOOL, vendor / "licenses", dirs_exist_ok=True)
    manifest = json.loads((EXIFTOOL / "exiftool-build.json").read_text(encoding="utf-8"))
    assets = {
        item["path"]: item["sha256"]
        for item in manifest["distribution"]
        if item["path"].endswith(("/index.js", ".wasm"))
    }
    if exiftool_package is None:
        with urlopen(NPM_PACKAGE, timeout=90) as response:
            package = response.read()
    else:
        package = exiftool_package.read_bytes()
    with tarfile.open(fileobj=io.BytesIO(package), mode="r:gz") as archive:
        for path, digest in assets.items():
            name = "runtime.wasm" if path.endswith(".wasm") else "index.js"
            member = archive.extractfile("package/" + path)
            if member is None:
                raise ValueError(f"Missing ExifTool asset: {path}")
            with member:
                content = member.read()
            if hashlib.sha256(content).hexdigest() != digest:
                raise ValueError(f"Unexpected ExifTool checksum: {path}")
            (vendor / name).write_bytes(content)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modules", type=Path, required=True, help="Directory with the three standalone VinPhoto modules")
    parser.add_argument("--output", type=Path, default=ROOT / "build" / "web")
    parser.add_argument("--exiftool-package", type=Path, help="Use an already downloaded npm archive")
    args = parser.parse_args()
    build_web(args.output, args.modules, args.exiftool_package)
