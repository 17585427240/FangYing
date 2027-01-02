# 方映 1.6.4 Windows x64 客户端

在仓库根目录用 PowerShell 7 执行以下命令。桌面程序从 [client/Program.cs](client/Program.cs) 启动。修改界面、渲染器或着色器时请编辑 `src/` 内的源文件。构建脚本会生成内嵌资源 `client/Studio.html`，不会改写独立网页版。

## 本地构建

构建使用本机已有的 Node.js、可解析的 `lucide`、.NET Framework x64 编译器和 Microsoft WebView2 SDK。运行需要 Microsoft Edge WebView2 运行时。生成的 EXE 没有发布者签名。脚本会先核验 WebView2 的三个微软 DLL 签名，并将组件许可和声明嵌入程序。

将 `FY_WEBVIEW2_SDK` 环境变量设为含 `lib`、`runtimes`、`LICENSE.txt` 和 `NOTICE.txt` 的 SDK 目录，或向构建命令传递 `-SdkPath`。默认也可使用仓库中的 `client/sdk` 或已备好的 `client/webview2.zip`。

~~~powershell
& .\client\build.ps1
(Get-Item -LiteralPath '.\outputs\方映投影渲染器-1.6.4.exe').VersionInfo.FileVersion
~~~

文件版本应为 `1.6.4.0`。普通构建会使用仓库内的预编译 WASM 文件。只有更改 `src/wasm/` 下的 C 源码时，才需要用本地 Zig 执行 `scripts/build-voxel.ps1` 重建对应模块。

## 功能检查

以下检查只使用内置资源和自动生成的投影。Node.js 测试需要支持内置 Blob、压缩流和 WebAssembly 的版本。告示牌测试使用可由 Node.js 解析的 `@napi-rs/canvas`。

~~~powershell
node .\tests\client163.cjs
node .\tests\gpu164.cjs
node .\tests\storage164.cjs
node --expose-gc .\tests\pageQA.cjs
node --expose-gc .\tests\guards162.cjs
node --expose-gc .\tests\verify161.cjs
& .\client\smoke.ps1 -Width 1024 -Motion -Camera
& .\client\smoke.ps1 -Fast -InputFile '.\outputs\tests\v163\client163.litematic' -Width 4096 -Motion -Camera -Transparent -MemoryCheck
~~~

`client163.cjs` 检查混合实体、铜台阶、告示牌、剖切、视图中心、区域数据传输和分块预览。它会在 `outputs/tests/v163/` 写入一个含 82 个非空气方块和 3 个实体的小投影。

先运行 `client163.cjs` 生成样本。`gpu164.cjs` 检查着色器数据格式、位宽边界、透明缓冲预算和条带覆盖。`storage164.cjs` 使用模拟 GPU 分配器，检查同一模型在压缩、释放和重传后由 CPU 绘制的像素与原图一致，并检查近景几何。真实 WebGPU 路径需要运行客户端检查。

客户端检查使用 `outputs/tests/client/FangYingCheck-*` 下的独立配置。加上 `-Fast` 会在此目录预置极速模式并核验界面读到的选项。查看 `result.log` 与 `render-check.png` 可确认导出是否成功。可选的 `-Oversize` 参数可传入由 `tests/limitFixture161.py` 生成的 `over-256.litematic`，检查取消、校验错误和超限后能否保留原投影。

## 显存检查

在上面的客户端检查命令中加入 `-MemoryCheck` 可将独立测试日志的采样定时器设为 100 毫秒。界面仍按约一秒刷新。实际间隔受调度、系统计数器和采样开销影响。加上 `-Transparent` 可检查透明 PNG。`-Cpu` 用于检查兼容路径。若有本地大型投影，可另行执行以下命令，文件路径需自行替换。

~~~powershell
& .\client\smoke.ps1 -Fast -MemoryCheck -InputFile '.\大型样本.litematic' -Camera -Width 4096
& .\client\smoke.ps1 -Fast -MemoryCheck -InputFile '.\大型样本.litematic' -Motion -Camera -Iso -Zoom 4 -Width 4096
~~~

第二条使用 2560 × 1369 测试窗口。脚本含画布检查、窗口截图和性能面板检查。日志里 `fy-perf` 的 `app.vram` 为方映和 WebView2 进程的专用显存采样值，`app.shared` 为共享显存，`app.ram` 为内存。以上按字节记录，除以 1048576 得到 MiB。缺失计数器应记为不可用。采样值可能遗漏短时峰值。

检查 `PNG profile` 和首帧的 `backend`、`ss` 与导出尺寸。普通 WebGPU 分块路径的 `bytes` 估算模型缓冲区驻留量，`encodedBytes` 为编码后模型总量，`windowBytes` 已包含在 `bytes` 内，`targetPeakBytes` 估算一次绘制中使用的临时缓冲。上述分配量不代表整进程占用。驱动、窗口合成、显示缩放和相机操作也会影响显存。

## 打包

使用本地 Python 3 运行以下命令。脚本从 [使用说明](docs/方映1.6.4-使用说明.txt) 生成 Windows 文本，核对 x64 文件头、程序版本和内嵌资源，再逐项校验压缩包内容和 CRC。

~~~powershell
python -I -B -X utf8 .\scripts\pack164.py
Get-Content -LiteralPath '.\outputs\方映1.6.4-校验.txt'
~~~

`outputs/方映1.6.4-客户端.zip` 只包含新版 EXE 和使用说明。校验文件单独列出 EXE、说明和 ZIP 的 SHA-256。`SOURCE-SHA256.txt` 用于校验源码、资源和构建输入，文本按 LF 计算，二进制资源保持原始字节。旧版构建说明和打包脚本仅供历史版本使用。
