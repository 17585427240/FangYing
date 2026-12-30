param([switch]$Staging, [string]$SdkPath=$env:FY_WEBVIEW2_SDK)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root=Split-Path -Parent $PSScriptRoot
$outputs=Join-Path $root 'outputs'
if ($SdkPath) { $SdkPath=(Resolve-Path -LiteralPath $SdkPath).Path }
Push-Location -LiteralPath $PSScriptRoot
try {
  # Use the existing SDK in place, or extract the supplied local SDK archive.
  $sdk=if ($SdkPath) { $SdkPath } else { Join-Path $PSScriptRoot 'sdk' }
  if (!$SdkPath -and !(Test-Path -LiteralPath (Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'))) {
    if (!(Test-Path -LiteralPath 'webview2.zip')) {
      throw 'Provide -SdkPath, FY_WEBVIEW2_SDK, client/sdk or client/webview2.zip.'
    }
    Expand-Archive -LiteralPath 'webview2.zip' -DestinationPath $sdk -Force
  }
  $core=Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll'
  $win=Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
  $loader=Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll'
  $license=Join-Path $sdk 'LICENSE.txt'
  $notice=Join-Path $sdk 'NOTICE.txt'
  foreach ($file in @($core,$win,$loader)) {
    $signature=Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
      throw "Invalid Microsoft DLL signature: $file"
    }
  }
  # Build the local client resource without touching the standalone page.
  & node (Join-Path $root 'build.cjs')
  if ($LASTEXITCODE -ne 0) {throw "Client resource compilation failed"}
  $html = (Resolve-Path -LiteralPath 'Studio.html').Path
  $build=Join-Path $outputs 'build'
  [void](New-Item -Path $build -ItemType Directory -Force)
  $exe = Join-Path $outputs '方映投影渲染器-1.6.2.exe'
  if ($Staging) { $exe = Join-Path $PSScriptRoot 'FangYingTrial.exe' }
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  $icon=Join-Path $build 'studio.ico'
  Push-Location -LiteralPath $build
  try {
    & $compiler '/nologo' '/target:exe' '/optimize+' '/codepage:65001' '/r:System.Drawing.dll' '/out:IconBuilder.exe' (Join-Path $PSScriptRoot 'IconBuilder.cs')
    if ($LASTEXITCODE -ne 0) { throw "Icon builder compilation failed" }
    & .\IconBuilder.exe
    if ($LASTEXITCODE -ne 0) { throw "Icon build failed" }
  } finally { Pop-Location }
  & $compiler '/nologo' '/target:winexe' '/optimize+' '/platform:x64' '/codepage:65001' '/win32manifest:app.manifest' "/win32icon:$icon" '/r:System.Drawing.dll' '/r:System.Windows.Forms.dll' "/r:$core" "/r:$win" "/resource:$core,Microsoft.Web.WebView2.Core.dll" "/resource:$win,Microsoft.Web.WebView2.WinForms.dll" "/resource:$loader,WebView2Loader.dll" "/resource:$html,Studio.html" "/resource:$license,WebView2.License" "/resource:$notice,WebView2.Notice" "/out:$exe" 'Program.cs' 'PerfSampler.cs'
  if ($LASTEXITCODE -ne 0) {throw "Desktop compilation failed"}
  Get-Item -LiteralPath $exe | Select-Object FullName,Length
} finally {
  Pop-Location
}
