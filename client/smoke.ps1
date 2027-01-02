param([string]$InputFile,[switch]$Staging,[switch]$Motion,[switch]$Camera,[switch]$Layers,[switch]$Displays,[switch]$TextDisplays,[switch]$NoTextBackground,[switch]$Cpu,[switch]$Iso,[switch]$Grid,[string]$Oversize,[ValidateSet(1024,2048,4096,8192)][int]$Width=1024,[ValidateSet(0,1,2,4,8,16,32,64,128,256)][int]$Zoom=0,[switch]$Fast,[switch]$Transparent,[switch]$MemoryCheck)
$ErrorActionPreference='Stop'
$binary = if ($Staging) { 'FangYingTrial.exe' } else { '../outputs/方映投影渲染器-1.6.6.exe' }
$exe=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot $binary)).Path
$arguments='--smoke-test'
if ($InputFile) { $arguments += ' "' + (Resolve-Path -LiteralPath $InputFile).Path + '"' }
$env:FY_SMOKE_ROOT=Join-Path (Split-Path -Parent $PSScriptRoot) 'outputs/tests/client'
[void](New-Item -ItemType Directory -Path $env:FY_SMOKE_ROOT -Force)
$env:FY_SMOKE_WIDTH=[string]$Width
$env:FY_SMOKE_MEMORY=if($MemoryCheck){"1"}else{"0"}
$env:FY_SMOKE_TRANSPARENT=if($Transparent){"1"}else{"0"}
$env:FY_SMOKE_FAST=if($Fast){"1"}else{"0"}
$env:FY_SMOKE_ZOOM=[string]$Zoom
$env:FY_SMOKE_MOTION=if($Motion){"1"}else{"0"}
$env:FY_SMOKE_CAMERA=if($Camera){"1"}else{"0"}
$env:FY_SMOKE_LAYERS=if($Layers){"1"}else{"0"}
$env:FY_SMOKE_DISPLAYS=if($Displays){"1"}else{"0"}
$env:FY_SMOKE_TEXT=if($TextDisplays -or $NoTextBackground){"1"}else{"0"}
$env:FY_SMOKE_INK=if($NoTextBackground){"1"}else{"0"}
$env:FY_SMOKE_GRID=if($Grid){"1"}else{"0"}
$env:FY_SMOKE_ISO=if($Iso){"1"}else{"0"}
$env:FY_SMOKE_CPU=if($Cpu){"1"}else{"0"}
$env:FY_SMOKE_OVERSIZE=if($Oversize){(Resolve-Path -LiteralPath $Oversize).Path}else{""}
$started=Get-Date
$result=Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait
Get-ChildItem -LiteralPath $env:FY_SMOKE_ROOT -Directory -Filter 'FangYingCheck-*' |
  Where-Object { $_.CreationTime -ge $started } | ForEach-Object {
    Write-Output $_.FullName
    Get-Content -LiteralPath (Join-Path $_.FullName 'result.log') -Encoding UTF8
  }
if ($result.ExitCode -ne 0) { throw "Smoke test failed: $($result.ExitCode)" }
