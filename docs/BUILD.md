# 构建 VinPhoto 1.3.1

需要 Python 3.11 或更新版本。以下命令从仓库根目录执行。下载相应版本 Release 的 `offline-modules.zip` 并解压。该目录中的 `denoise.html`、`trail.html` 和 `hdr.html` 提供 VinPhoto 主界面使用的导入和任务接口。[原始工程](../modules/README.md)也可以独立构建。

网页构建从 npm 获取固定版本的 ExifTool WASM，并按公布的 SHA-256 校验 JavaScript 和 WASM 文件。可以用 `--exiftool-package`（PowerShell 中为 `-ExifToolPackage`）指定已经下载的同一个 npm 压缩包。

`integration/` 保存 VinPhoto 对早期独立工具的接入代码，包括任务接口、HDR 调整、RAW 兼容补丁和配色。它记录了当时对网页构建产物的变更，提供匹配的离线模块后，下面的构建脚本直接使用这些模块。

若从 1.3.0 的旧离线模块重建 RAW 补丁，使用 [FlashRaw 0.7.0 的 npm 压缩包](https://registry.npmjs.org/flashraw/-/flashraw-0.7.0.tgz) 和 esbuild：

```sh
python scripts/build_flashraw_worker.py flashraw-0.7.0.tgz build/flashraw-worker.js
python scripts/replace_legacy_raw.py /path/to/legacy-modules build/flashraw-worker.js build/release-modules
```

## 浏览器

```sh
python scripts/build_web.py --modules /path/to/modules
python -m http.server 8000 --bind 127.0.0.1 --directory build/web
```

在当前浏览器打开 <http://127.0.0.1:8000/>。通过本机 HTTP 访问可加载模块脚本和 Worker。

## Android

使用 JDK 17、Android SDK Platform 35 和 Android SDK Build-Tools 35.0.0。设置 `ANDROID_HOME` 和 `JAVA_HOME` 后运行：

```sh
python scripts/build_android.py --modules /path/to/modules
```

脚本把已对齐的未签名 APK 写入 `build/`。要在设备上安装，可用自己的密钥签名。传入 `--keystore /path/to/key.p12 --key-alias your-alias`，通过环境变量 `VINPHOTO_KEYSTORE_PASSWORD` 提供密码。由自己的密钥签名的包需要以同一密钥签署后续更新。

## Windows

使用 64 位 Windows 10 或更新版本、.NET Framework 4.6.2 或更新版本和 PowerShell 7。下载并解压 [Microsoft.Web.WebView2 1.0.4370.26](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26) 的 NuGet 包，向脚本传入解压后的目录：

```powershell
./scripts/build_windows.ps1 -Modules C:\path\to\modules -WebView2Sdk C:\path\to\sdk
```

可运行的应用写入 `build/windows/`，运行环境使用系统安装的 WebView2。构建离线安装包时，另外传入 `-FixedRuntime` 和 `-MakeNsis`，指向解压的 x64 Fixed Version WebView2 Runtime 和 NSIS 编译器。安装包写入 `build/`。
