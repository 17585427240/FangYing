# 方映 1.6.2 Windows x64 客户端

本目录是发布时的源码快照。下列命令使用项目根目录的 work 与 outputs。快照内路径相对 work，文件清单见 SOURCE-SHA256.txt。构建时保留 work/client/sdk 内的 WebView2 SDK，或提供 work/client/webview2.zip。需要 Node.js、lucide、.NET Framework x64 编译器与 WebView2 运行时。WebView2 的三个 DLL 由构建脚本验证微软签名。客户端本身没有发行者签名。

## 构建与验证

~~~powershell
$env:NODE_PATH=Join-Path (Split-Path (Split-Path (Get-Command node).Source)) 'node_modules'
$env:PYTHONUTF8='1'
& .\work\client\build.ps1 -Staging
& .\work\client\build.ps1
python work/pack162.py
~~~

修改 voxel.c 或 page.c 后先执行 work/build-voxel.ps1，使用 Zig 编译为 WebAssembly。预编译结果已经包含在快照中。客户端构建会生成其内部资源 work/client/Studio.html，不更新独立网页版。试运行使用 work/client/FangYingTrial.exe，发布文件为 outputs/方映投影渲染器-1.6.2.exe。打包前需要在 outputs 放置同版本的使用说明。发布文件校验值见 work/v162/SHA256SUMS.txt。

## 性能路径

- nbt.js 按页保存常规方块展示实体，验证变换和标签的条件后才复用解析流程。denseDisplay.js、sheet.js、overlap.js 选择规则薄片或重叠玻璃的表示。通用展示实体继续用 display.js 与 displayRay.js。
- voxel.c 在 32³ 分块中查找相同内容，验证全部字节后才重用。voxel.js 和 parallel.js 让统计与解压重叠。grid.js 对几何、重复程度和材质作适用性检查，不合适的投影走原有渲染器。grid.wgsl 与 gridCpu.js 分别支持 WebGPU 和 CPU。
- 客户端只将性能及导航偏好存入本机方映设置文件，第一次升级时会读取已有偏好。压力测试通过独立 WebView2 目录隔离，结束后自动退出。

## 本地回归

以下验证使用本机样本。先运行 work/v162/inspect.py 生成实体独立读数，文件边界测试需要 work/limitFixture161.py 产生的样本。检查输出图像使用 sharp。测试日志保存在 work/v162，各次正式版运行的详细记录位于对应日志首行指向的目录。

~~~powershell
python work/v162/inspect.py
foreach ($script in 'reader162','over162','sheet162','guards162','gridRef162','checkgrid162','axisGrid162','census162','invisible162'){
    node --expose-gc ("work/"+$script+".cjs")
    if ($LASTEXITCODE -ne 0){throw $script}
}
node --expose-gc work/verify161.cjs --boundary
$inputFile='D:\QQ文件\TuffViewer_DDA_Hell_20MB.litematic'
& .\work\client\smoke.ps1 -InputFile $inputFile -Width 4096 -Iso -Grid -Zoom 256
& .\work\client\smoke.ps1 -InputFile $inputFile -Width 4096 -Iso -Motion -Camera -Zoom 256
& .\work\client\smoke.ps1 -InputFile $inputFile -Width 1024 -Grid -Zoom 256 -Cpu
~~~

work/report162.py 用于校验本次发布保留的各组日志、图像、压缩包和边界测试，生成中文报告。其计时与对比断言对应本次测量。新机器重新基准测试时应记录新的时间和实际显卡，保留原发布记录。
