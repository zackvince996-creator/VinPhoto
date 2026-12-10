"""Bundle the pinned FlashRaw worker for use inside VinPhoto's offline modules."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PACKAGE_SHA256 = "c6cabc30a1bc836e16a9fd80b8c98069f2037bd9bbc8825d40d7277d095fc305"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("npm_tarball", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--esbuild", default="esbuild")
args = parser.parse_args()
if hashlib.sha256(args.npm_tarball.read_bytes()).hexdigest() != PACKAGE_SHA256:
    parser.error("Expected the published FlashRaw 0.7.0 npm archive")
output = args.output.resolve()
esbuild = shutil.which(args.esbuild)
if esbuild is None:
    parser.error("An esbuild executable is required")

with tempfile.TemporaryDirectory(prefix="vinphoto-flashraw-") as temp:
    directory = Path(temp)
    dependency = directory / "node_modules" / "flashraw"
    with tarfile.open(args.npm_tarball, "r:gz") as package:
        for entry in package.getmembers():
            if entry.isfile() and entry.name.startswith("package/"):
                relative = Path(entry.name.removeprefix("package/"))
                if relative.is_absolute() or ".." in relative.parts:
                    raise ValueError("Invalid package path")
                target = dependency / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(package.extractfile(entry).read())
    shutil.copyfile(dependency / "dist" / "flashraw.wasm", directory / "flashraw.wasm")
    shutil.copyfile(ROOT / "integration" / "flashraw-worker.js", directory / "worker.js")
    subprocess.run(
        [esbuild, "worker.js", "--bundle", "--platform=browser", "--format=iife",
         "--loader:.wasm=dataurl", "--minify", "--define:import.meta.url=self.location.href",
         f"--outfile={output}"],
        cwd=directory,
        check=True,
    )
