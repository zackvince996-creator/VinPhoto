# VinPhoto 图像处理模块

- `vindenoise/` 保留 VinDenoise 的界面、对齐与多帧降噪代码。
- `vintrail/` 保留 VinTrail 的界面、星轨叠加与导出代码。
- `vinhdr/` 保留 VinHDR 的界面、对齐与多曝光融合代码。

各目录的 `package-lock.json` 对应原工程的 npm 依赖。用 Node.js 24 和 npm，在各目录运行 `npm ci`，然后用 `npm run build:dev` 生成独立网页构建。独立工程保留原始网页应用的入口和脚本。VinPhoto 内嵌版还需要 [集成步骤和已适配的离线 HTML](../docs/BUILD.md)。

VinDenoise 从锁定的 `@wasmedia/wlibraw` 发布包加载 WASM。VinTrail 现在引用锁定的官方 `libraw-wasm 1.6.0`。原 1.3.0 内嵌模块使用过一份不同的 LibRaw 构建，RAW 输出和相机兼容性需在发布新版前重新验证。见 [第三方组件](../THIRD_PARTY.md)。
