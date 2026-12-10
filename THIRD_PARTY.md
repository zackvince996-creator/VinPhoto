# 第三方组件

- 照片信息使用 [ExifTool WASM 1.0.11](https://github.com/colorhythm/exiftool-wasm/tree/19f13f80aeea97822756a1cbbc952b0709e6632d)，采用 Apache-2.0。该包包含 ExifTool 13.66、Perl 5.42.0 和 ZeroPerl。原项目链接、许可证文本和构建哈希位于 [third-party/exiftool](third-party/exiftool)。
- Windows 使用 [Microsoft WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)，构建时从 Microsoft 取得 SDK，安装包可包含遵循 Microsoft 条款的 Fixed Version Runtime。
- Android 在设备的系统 WebView 中执行网页部分。
- 构建脚本可加载外部提供的 VinDenoise、VinTrail 和 VinHDR 离线 HTML。1.3.0 原安装包内确认有 [wlibraw 0.3.0](https://gitlab.com/wasmedia/wlibraw/-/tree/66ffe1eaf813f09514f209b0538236e229c8da6f)（WASM 为 LGPL-2.1-only）和 [FlashRaw 0.3.1](https://github.com/ybouane/flashraw/tree/61c32fb1abbc9e819084e01e62703ceb4c4998db)（MIT 或 Apache-2.0）。旧模块另有一份尚未匹配到对应构建来源的 LibRaw WASM。
