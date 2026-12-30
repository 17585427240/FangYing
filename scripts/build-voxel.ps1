# Optional. The client normally uses the precompiled modules in src/wasm.
param([string]$ZigPath=$env:FY_ZIG)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$zig=if ($ZigPath) { (Resolve-Path -LiteralPath $ZigPath).Path } else { Join-Path $root 'wasm-compiler/ziglang/zig.exe' }
if (!(Test-Path -LiteralPath $zig)) { $zig=(Get-Command zig -CommandType Application).Source }
$globalCache=$env:ZIG_GLOBAL_CACHE_DIR
$localCache=$env:ZIG_LOCAL_CACHE_DIR
Push-Location -LiteralPath (Join-Path $root 'src/wasm')
try {
  $env:ZIG_GLOBAL_CACHE_DIR=Join-Path $root 'outputs/build/zig/cache'
  $env:ZIG_LOCAL_CACHE_DIR=Join-Path $root 'outputs/build/zig/local'
  & $zig cc -target wasm32-freestanding -nostdlib -ffreestanding -O3 -msimd128 -mbulk-memory '-Wl,--no-entry' '-Wl,--export-memory' '-Wl,--strip-all' -o voxel.wasm voxel.c
  if ($LASTEXITCODE -ne 0) { throw "voxel.c build failed" }
  & $zig cc -target wasm32-freestanding -nostdlib -ffreestanding -O3 -msimd128 -mbulk-memory '-Wl,--no-entry' '-Wl,--export-memory' '-Wl,--strip-all' -o page.wasm page.c
  if ($LASTEXITCODE -ne 0) { throw "page.c build failed" }
  Get-Item -LiteralPath 'voxel.wasm','page.wasm' | Select-Object Length,FullName
} finally {
  Pop-Location
  $env:ZIG_GLOBAL_CACHE_DIR=$globalCache
  $env:ZIG_LOCAL_CACHE_DIR=$localCache
}
