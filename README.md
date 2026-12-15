# VinPhoto

[![下载 Windows 64 位安装包](assets/download-windows.svg)](https://github.com/zackvince996-creator/VinPhoto/releases/download/v1.3.1/VinPhoto-Setup-1.3.1-x64.exe)
[![下载 Android 1.4.0 APK](assets/download-android.svg)](https://github.com/zackvince996-creator/VinPhoto/releases/download/v1.4.0/VinPhoto-1.4.0-Android.apk)

VinPhoto 是一款面向 Windows 和 Android 的本地摄影工具。它可以把一组连拍合成更干净的夜景、把多张星空照片叠成星轨，也可以融合不同曝光的照片，保留高光和阴影细节。照片在设备本地处理，成片可从任务中另存。

![VinPhoto 1.3.1 主界面，显示降噪、星轨、HDR、照片信息和坏点检测入口](assets/vinphoto-home-1.3.1.png)

## 可以用它做什么

- **VinDenoise · 多帧降噪**。对齐同一场景的多张连拍，再做堆栈降噪，适合夜景和高 ISO 拍摄。可以导出 JPEG 或 16 位 TIFF，便于继续后期。
- **VinTrail · 星轨叠加**。把固定机位拍摄的一组星空照片按顺序叠加，生成连续星轨。
- **VinHDR · 多曝光合成**。融合一组包围曝光照片，适合明暗反差大的场景。可以选原尺寸，也可以用自动尺寸控制内存占用。
- **索尼连拍分组**。按拍摄序列整理混在一起的索尼原片，检查分组后选一组开始处理。
- **照片信息与快门次数**。查看拍摄参数、作者和版权，也能查看嵌入的 C2PA 或 SEAL 签名资料。快门次数取决于原片里的厂商字段，签名资料仅供查看。
- **相机坏点检测**。导入 1–5 张同尺寸 JPEG 或 PNG，可在预览上定位暗场亮点或亮场暗点。多张比较可以找出反复出现在同一位置的候选点。

## 怎么开始

1. 从页面顶部下载安装包。电脑版支持 **Windows 10 或更新版本（64 位）**，手机版支持 **Android 8.0 或更新版本**。还可以在 [Releases](https://github.com/zackvince996-creator/VinPhoto/releases) 查看发布记录和 SHA-256 校验文件。
2. 打开 VinPhoto，按拍摄目的选择降噪、星轨或 HDR，再导入一组原片。
3. 选择输出格式，开始合成。完成后点开任务预览并另存成片。

**Sony RAW 兼容性**。1.3.1 已用 **α7R VI（ILCE-7RM6）** 和 **α7 V（ILCE-7M5）** 的实拍 ARW 完成降噪、星轨和 HDR 合成测试。α7 V 的压缩 RAW HQ 和无损压缩 RAW 样片均已通过解码检查。

## 源码和构建

仓库包含 VinPhoto 的主界面、照片信息和坏点检测、Windows 和 Android 外壳，以及 [VinDenoise、VinTrail 和 VinHDR 的原始工程](modules/README.md)。适配器保存于 `integration/`。[构建说明](docs/BUILD.md) 说明如何把三个模块的离线 HTML 制成 VinPhoto 的网页与安装包，并列出复现旧版所需的输入。

VinPhoto 自有源码依据 [MIT](LICENSE) 发布。第三方组件各自沿用原有许可证。
