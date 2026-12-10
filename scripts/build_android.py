"""Build an aligned Android APK. Signing uses a key supplied by the builder."""
import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from build_web import ROOT, build_web

ANDROID = ROOT / "android"


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def build(args, work):
    sdk_tools = args.build_tools or args.sdk / "build-tools" / "35.0.0"
    android_jar = args.sdk / "platforms" / "android-35" / "android.jar"
    suffix = ".exe" if os.name == "nt" else ""
    java_bin = args.java_home / "bin" if args.java_home else None
    aapt2 = sdk_tools / ("aapt2" + suffix)
    zipalign = sdk_tools / ("zipalign" + suffix)
    java = java_bin / ("java" + suffix) if java_bin else "java"
    javac = java_bin / ("javac" + suffix) if java_bin else "javac"
    generated, classes, dex, resources = (work / name for name in ("generated", "classes", "dex", "res"))
    for path in (generated, classes, dex, resources):
        path.mkdir()
    shutil.copytree(ANDROID / "res", resources, dirs_exist_ok=True)
    (resources / "drawable").mkdir()
    shutil.copyfile(ROOT / "assets" / "VinPhoto-512.png", resources / "drawable" / "vinphoto_icon.png")
    assets = work / "assets"
    build_web(assets, args.modules, args.exiftool_package, android=True)

    compiled, unsigned = work / "resources.zip", work / "unsigned.apk"
    run(aapt2, "compile", "--dir", resources, "-o", compiled)
    run(aapt2, "link", "-I", android_jar, "--manifest", ANDROID / "AndroidManifest.xml",
        "--java", generated, "-A", assets, "-o", unsigned, compiled)
    sources = sorted(ANDROID.glob("*.java")) + sorted(generated.rglob("*.java"))
    run(javac, "-encoding", "UTF-8", "-source", "8", "-target", "8",
        "-classpath", android_jar, "-d", classes, *sources)
    run(java, "-cp", sdk_tools / "lib" / "d8.jar", "com.android.tools.r8.D8",
        "--lib", android_jar, "--min-api", "26", "--output", dex, *sorted(classes.rglob("*.class")))
    with ZipFile(unsigned, "a", compression=ZIP_DEFLATED) as apk:
        for entry in sorted(dex.glob("classes*.dex")):
            apk.write(entry, entry.name)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    aligned = work / "aligned.apk"
    run(zipalign, "-P", "16", "-f", "4", unsigned, aligned)
    if args.keystore:
        signer = [java, "-jar", sdk_tools / "lib" / "apksigner.jar"]
        run(*signer, "sign", "--ks", args.keystore, "--ks-key-alias", args.key_alias,
            "--ks-pass", "env:VINPHOTO_KEYSTORE_PASSWORD", "--v4-signing-enabled", "false",
            "--out", args.output, aligned)
        run(*signer, "verify", args.output)
    else:
        shutil.copyfile(aligned, args.output)
    run(zipalign, "-c", "-P", "16", "4", args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modules", type=Path, required=True)
    parser.add_argument("--exiftool-package", type=Path)
    parser.add_argument("--sdk", type=Path, default=os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT"))
    parser.add_argument("--build-tools", type=Path)
    parser.add_argument("--java-home", type=Path, default=os.environ.get("JAVA_HOME"))
    parser.add_argument("--keystore", type=Path)
    parser.add_argument("--key-alias")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.sdk is None:
        parser.error("Set ANDROID_HOME or supply --sdk")
    if args.keystore and (not args.key_alias or not os.environ.get("VINPHOTO_KEYSTORE_PASSWORD")):
        parser.error("Signing requires --key-alias and VINPHOTO_KEYSTORE_PASSWORD")
    if args.output is None:
        filename = "VinPhoto-1.3.1-Android.apk" if args.keystore else "VinPhoto-1.3.1-Android-unsigned.apk"
        args.output = ROOT / "build" / filename
    with tempfile.TemporaryDirectory(prefix="vinphoto-android-") as workspace:
        build(args, Path(workspace))
