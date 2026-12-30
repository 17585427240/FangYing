param([switch]$Staging)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location -LiteralPath $PSScriptRoot
try {
  $sdk='sdk'
  if (!(Test-Path 'sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll')) {
    Expand-Archive -LiteralPath 'webview2.zip' -DestinationPath $sdk -Force
  }
  $core='sdk/lib/net462/Microsoft.Web.WebView2.Core.dll'
  $win='sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll'
  $loader='sdk/runtimes/win-x64/native/WebView2Loader.dll'
  foreach ($file in @($core,$win,$loader)) {
    $signature=Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
      throw "Invalid Microsoft DLL signature: $file"
    }
  }
  # Build the local client resource without touching the standalone page.
  $priorNodePath=$env:NODE_PATH
  try {
    $modules=Join-Path (Split-Path (Split-Path (Get-Command node).Source)) 'node_modules'
    $env:NODE_PATH=if ($priorNodePath) { "$priorNodePath;$modules" } else { $modules }
    & node ..\build.cjs
    if ($LASTEXITCODE -ne 0) {throw "Client resource compilation failed"}
  } finally { $env:NODE_PATH=$priorNodePath }
  $html = (Resolve-Path -LiteralPath 'Studio.html').Path
  $exe = Join-Path (Resolve-Path -LiteralPath '../../outputs').Path '方映投影渲染器-1.6.2.exe'
  if ($Staging) { $exe = Join-Path $PSScriptRoot 'FangYingTrial.exe' }
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  & $compiler '/nologo' '/target:exe' '/optimize+' '/codepage:65001' '/r:System.Drawing.dll' '/out:IconBuilder.exe' 'IconBuilder.cs'
  if ($LASTEXITCODE -ne 0) {throw "Icon builder compilation failed"}
  & .\IconBuilder.exe
  if ($LASTEXITCODE -ne 0) {throw "Icon build failed"}
  & $compiler '/nologo' '/target:winexe' '/optimize+' '/platform:x64' '/codepage:65001' '/win32manifest:app.manifest' '/win32icon:studio.ico' '/r:System.Drawing.dll' '/r:System.Windows.Forms.dll' "/r:$core" "/r:$win" "/resource:$core,Microsoft.Web.WebView2.Core.dll" "/resource:$win,Microsoft.Web.WebView2.WinForms.dll" "/resource:$loader,WebView2Loader.dll" "/resource:$html,Studio.html" '/resource:sdk/LICENSE.txt,WebView2.License' '/resource:sdk/NOTICE.txt,WebView2.Notice' "/out:$exe" 'Program.cs' 'PerfSampler.cs'
  if ($LASTEXITCODE -ne 0) {throw "Desktop compilation failed"}
  Get-Item -LiteralPath $exe | Select-Object FullName,Length
} finally {
  Pop-Location
}
