# 方映（FangYing）

方映 1.6.2 是一个 Windows x64 投影渲染器。本仓库包含客户端源码、资源、构建脚本和测试。

项目包括投影读取、场景构建、WebGPU 渲染、界面与性能监视，并支持图片导出。

## 使用

构建并启动 Windows 客户端后，可在界面中打开投影文件、查看场景并导出图片。运行客户端需要 WebView2 运行时。

## 构建

构建需要 Node.js、lucide、.NET Framework x64 编译器和 Microsoft WebView2 SDK。环境准备、构建、打包和测试步骤请参阅 [BUILD-1.6.2.md](BUILD-1.6.2.md)。

## 目录

- `src/`：JavaScript、样式、着色器、WASM 和界面模板
- `assets/`：模型、纹理库和内置示例
- `client/`：Windows 客户端及构建、测试脚本
- `scripts/`：WASM 重编、打包和实测报告工具
- `tests/`：Node.js 测试与测试数据工具

源文件校验清单见 [SOURCE-SHA256.txt](SOURCE-SHA256.txt)。
