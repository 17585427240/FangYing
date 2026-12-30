# Optional build step. The small precompiled wasm is bundled into the HTML.
$ErrorActionPreference='Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
  $zig=Join-Path $PSScriptRoot 'wasm-compiler/ziglang/zig.exe'
  if (!(Test-Path -LiteralPath $zig)) { $zig=(Get-Command zig).Source }
  $env:ZIG_GLOBAL_CACHE_DIR=Join-Path $PSScriptRoot 'wasm-compiler/cache'
  $env:ZIG_LOCAL_CACHE_DIR=Join-Path $PSScriptRoot 'wasm-compiler/local'
  & $zig cc -target wasm32-freestanding -nostdlib -ffreestanding -O3 -msimd128 -mbulk-memory '-Wl,--no-entry' '-Wl,--export-memory' '-Wl,--strip-all' -o voxel.wasm voxel.c
  if ($LASTEXITCODE -ne 0) { throw "voxel.c build failed" }
  & $zig cc -target wasm32-freestanding -nostdlib -ffreestanding -O3 -msimd128 -mbulk-memory '-Wl,--no-entry' '-Wl,--export-memory' '-Wl,--strip-all' -o page.wasm page.c
  if ($LASTEXITCODE -ne 0) { throw "page.c build failed" }
  Get-Item -LiteralPath 'voxel.wasm','page.wasm' | Select-Object Length,FullName
} finally {Pop-Location}
