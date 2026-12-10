# 第三方组件

- 照片信息使用 [ExifTool WASM 1.0.11](https://github.com/colorhythm/exiftool-wasm/tree/19f13f80aeea97822756a1cbbc952b0709e6632d)，采用 Apache-2.0。该包包含 ExifTool 13.66、Perl 5.42.0 和 ZeroPerl。原项目链接、许可证文本和构建哈希位于 [third-party/exiftool](third-party/exiftool)。
- Windows 使用 [Microsoft WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)，构建时从 Microsoft 取得 SDK，安装包可包含遵循 Microsoft 条款的 Fixed Version Runtime。
- Android 在设备的系统 WebView 中执行网页部分。
- 图像处理工程的完整 npm 版本清单见 `modules/*/package-lock.json`。VinDenoise 使用 [wlibraw 0.3.0](https://gitlab.com/wasmedia/wlibraw/-/tree/66ffe1eaf813f09514f209b0538236e229c8da6f)（WASM 为 LGPL-2.1-only），VinHDR 使用 [FlashRaw 0.3.1](https://github.com/ybouane/flashraw/tree/61c32fb1abbc9e819084e01e62703ceb4c4998db)（MIT 或 Apache-2.0），VinTrail 原工程使用 [LibRaw-Wasm 1.6.0](https://github.com/ybouane/LibRaw-Wasm/tree/v1.6.0)（包装层为 ISC，LibRaw 自身采用 LGPL-2.1 或 CDDL-1.0）。
- VinPhoto 1.3.0 的旧安装包内还有一份独立的 LibRaw WASM（SHA-256 `4b6641f2a234abf6508eab484eb6146c842b405d903e807ea82ca45d02bd9e5d`）。该构建无法和锁定的上游发行文件对应，附件的 Grok 导出也未提供生成它的源码。仓库的 VinTrail 独立工程引用已知的官方版本。MIT 许可证适用于 VinPhoto 自有代码，第三方的条款仍适用于对应部分。
- VinPhoto 1.3.1 离线版以 [FlashRaw 0.7.0](https://github.com/ybouane/flashraw/tree/c9bddadc7113cf21f3ab1fa691b865f30158017b) 替换上述旧解码器。新版安装包内附有 [第三方许可及对应源码链接](third-party/redistribution/README.txt)。
