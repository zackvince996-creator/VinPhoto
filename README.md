# VinPhoto

[![下载 Windows 64 位安装包](assets/download-windows.svg)](https://github.com/zackvince996-creator/VinPhoto/releases/download/v1.3.1/VinPhoto-Setup-1.3.1-x64.exe)
[![下载 Android APK](assets/download-android.svg)](https://github.com/zackvince996-creator/VinPhoto/releases/download/v1.3.1/VinPhoto-1.3.1-Android.apk)

VinPhoto 是一款面向 Windows 和 Android 的本地照片处理工具，集成多帧降噪、星轨叠加、HDR、索尼连拍分组、照片元数据和相机坏点检测。安装包见 [GitHub Releases](https://github.com/zackvince996-creator/VinPhoto/releases)。

- **照片信息**可以显示相机原片中的拍摄参数、署名、版权和嵌入的签名资料。快门次数取决于相机是否写入可识别字段。签名信息仅供查看。
- **相机坏点检测**可比对 1–5 张同尺寸 JPEG 或 PNG，在预览中定位重复出现的异常像素。建议复拍确认。

## 源码和构建

仓库包含 VinPhoto 的主界面、照片信息和坏点检测、Windows 和 Android 外壳，以及 [VinDenoise、VinTrail 和 VinHDR 的原始工程](modules/README.md)。适配器保存于 `integration/`。[构建说明](docs/BUILD.md) 说明如何把三个模块的离线 HTML 制成 VinPhoto 的网页与安装包，并列出复现旧版所需的输入。

VinPhoto 自有源码依据 [MIT](LICENSE) 发布。第三方组件各自沿用原有许可证。
