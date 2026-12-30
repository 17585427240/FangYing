# 方映 1.6.2 Windows x64 客户端

在当前仓库根目录运行下列命令。桌面入口为 [client/Program.cs](client/Program.cs)，[build.cjs](build.cjs) 将模板、渲染代码、样式和资源合并为客户端内嵌的 `client/Studio.html`。需要修改画面时编辑源文件并重新构建，避免直接改生成的 HTML。

## 目录

| 位置 | 内容 |
| --- | --- |
| `src/js/` | 投影读取、场景构建、渲染、界面和性能监视 |
| `src/css/` | 主界面、性能面板、全景导航样式 |
| `src/shaders/` | WebGPU 使用的 WGSL 着色器 |
| `src/wasm/` | 体素与分页模块的 C 源码和预编译 WASM |
| `src/templates/` | 界面模板 `frame.html` |
| `assets/` | 模型及纹理库 `library.gz`、内置示例 `example.json` |
| `client/` | Windows 客户端、清单、应用图标和桌面构建与测试脚本 |
| `scripts/` | 可选的 WASM 重编、打包和实测报告工具 |
| `tests/` | Node.js 测试、测试数据生成与独立读取对照 |
| `outputs/` | 本机生成的正式版、编译中间文件和测试数据，已由 Git 忽略 |

[SOURCE-SHA256.txt](SOURCE-SHA256.txt) 的路径相对仓库根目录。校验文本时把 CRLF 换行转为 LF，二进制文件直接按字节校验。

## 本地构建

需要已可用的 Node.js、可由 Node 解析的 `lucide`，以及 .NET Framework x64 编译器和 Microsoft WebView2 SDK。运行程序需要 WebView2 运行时。以下命令使用 PowerShell 7。脚本优先查找项目依赖，也会查找当前 Node 安装目录附带的模块，无需在脚本中指定某台电脑的路径。

~~~powershell
node .\build.cjs
~~~

桌面构建会自动执行上述资源合并步骤。可使用 `client/sdk/` 下的现有 SDK，或已备好的本地 `client/webview2.zip`。SDK 在别处时，给构建命令传入 `-SdkPath`，也可将环境变量 `FY_WEBVIEW2_SDK` 指向含 `lib`、`runtimes`、`LICENSE.txt` 和 `NOTICE.txt` 的 SDK 根目录。构建脚本检查三个 WebView2 DLL 的微软签名，生成的客户端自身未作发布者签名。

~~~powershell
# 试运行版保留在 client/FangYingTrial.exe
& .\client\build.ps1 -Staging
& .\client\smoke.ps1 -Staging -Width 1024

# 正式版生成在 outputs/方映投影渲染器-1.6.2.exe
& .\client\build.ps1
& .\client\smoke.ps1 -Width 1024
~~~

只有改动 `src/wasm/voxel.c` 或 `src/wasm/page.c` 后才需要重编这两个模块。使用现有的 Zig，可通过 `-ZigPath` 或 `FY_ZIG` 指定可执行文件。脚本也会查找仓库内的 `wasm-compiler/ziglang/zig.exe` 及 PATH 中的 Zig。

~~~powershell
& .\scripts\build-voxel.ps1
& .\client\build.ps1
~~~

打包时先将本版本使用说明放在 `outputs/方映1.6.2-使用说明.txt`。执行 `python .\scripts\pack162.py` 后，发布包为 `outputs/方映1.6.2-客户端.zip`，文件校验值写入 `outputs/tests/v162/SHA256SUMS.txt`。

## 渲染代码索引

- [nbt.js](src/js/nbt.js) 分页保存展示实体。[denseDisplay.js](src/js/denseDisplay.js)、[sheet.js](src/js/sheet.js) 和 [overlap.js](src/js/overlap.js) 处理薄片与重叠玻璃，常规展示实体使用 [display.js](src/js/display.js) 和 [displayRay.js](src/js/displayRay.js)。
- [voxel.c](src/wasm/voxel.c) 校验分块后复用相同内容。[voxel.js](src/js/voxel.js) 和 [parallel.js](src/js/parallel.js) 配合处理解压与统计。[grid.js](src/js/grid.js) 选择适用的渲染方式，[grid.wgsl](src/shaders/grid.wgsl) 和 [gridCpu.js](src/js/gridCpu.js) 分别负责显卡和 CPU 计算。
- 压力测试使用独立的 WebView2 目录，测试结束后程序自动退出。详细日志和 PNG 留在 `outputs/tests/client/FangYingCheck-*`。

## 本地验证

基础测试使用仓库内的资源和自动生成的样本。生成的测试数据统一位于 `outputs/tests/`。

~~~powershell
foreach ($name in 'pageQA','census162','verify161','guards162') {
    node --expose-gc ".\tests\$name.cjs"
    if ($LASTEXITCODE -ne 0) { throw $name }
}
~~~

真实投影对照使用本地样本，默认目录为 `D:\QQ文件`。可将 `FY_SAMPLES` 设置为其他已有目录。独立读取检查会先把三份展示实体投影的统计写入 `outputs/tests/v162/`，供 `reader162.cjs` 核对。`reader264.cjs` 另需样本目录中的 `large-test.litematic`，也可用 `FY_LARGE_TEST` 指定该文件的完整路径。

~~~powershell
$env:PYTHONUTF8 = '1'
$env:FY_SAMPLES = 'D:\QQ文件'
python .\tests\inspect162.py
if ($LASTEXITCODE -ne 0) { throw '独立读取检查失败' }
foreach ($name in 'reader162','verify155','over162','sheet162','gridRef162','checkgrid162','axisGrid162','invisible162') {
    node --expose-gc ".\tests\$name.cjs"
    if ($LASTEXITCODE -ne 0) { throw $name }
}
node --expose-gc .\tests\reader264.cjs --limits
$inputFile = Join-Path $env:FY_SAMPLES 'TuffViewer_DDA_Hell_20MB.litematic'
& .\client\smoke.ps1 -InputFile $inputFile -Width 4096 -Iso -Grid -Zoom 256
& .\client\smoke.ps1 -InputFile $inputFile -Width 4096 -Iso -Motion -Camera -Zoom 256
& .\client\smoke.ps1 -InputFile $inputFile -Width 1024 -Grid -Zoom 256 -Cpu
~~~

可选的 256 GiB 边界测试会在 `outputs/tests/v161/` 生成两个各约 255 MiB 的压缩样本。运行 `python .\tests\limitFixture161.py` 后，再运行 `node --expose-gc .\tests\verify161.cjs --boundary`。

`tests/compare162.cjs` 依赖 sharp，读取 `outputs/tests/v162/` 下的两份客户端日志。日志第一行是对应的测试目录。`scripts/report162.py` 用于复核 1.6.2 发布时的完整基准数据，依赖发布时保存的日志、解包验证目录、截图及特定计时结果。日常构建和基础测试均无需这套历史数据。
