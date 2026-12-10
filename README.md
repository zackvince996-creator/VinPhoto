# VinPhoto

VinPhoto 是一款面向 Windows 和 Android 的本地照片处理工具。1.3.0 集成多帧降噪、星轨叠加、HDR、索尼连拍分组、照片元数据和相机坏点检测。

- **照片信息**可以显示相机原片中的拍摄参数、署名、版权和嵌入的签名资料。快门次数取决于相机是否写入可识别字段。签名信息仅供查看。
- **相机坏点检测**可比对 1–5 张同尺寸 JPEG 或 PNG，在预览中定位重复出现的异常像素。建议复拍确认。

## 源码和构建

此源码快照包含 VinPhoto 的主界面、照片信息和坏点检测、Windows 和 Android 外壳，以及构建脚本。构建完整应用需要另外取得 VinDenoise、VinTrail 和 VinHDR 的离线 HTML。详见 [构建说明](docs/BUILD.md) 和 [第三方组件](THIRD_PARTY.md)。

VinPhoto 自有源码依据 [MIT](LICENSE) 发布。第三方组件各自沿用原有许可证。
