param(
    [Parameter(Mandatory)][string]$Modules,
    [Parameter(Mandatory)][string]$WebView2Sdk,
    [string]$FixedRuntime,
    [string]$MakeNsis = 'makensis.exe',
    [string]$Python = 'python',
    [string]$ExifToolPackage
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$Project = Split-Path -Parent $PSScriptRoot
$Build = Join-Path $Project 'build'
$App = Join-Path $Build 'windows'
$App = New-Item -ItemType Directory -Force -Path $App
$Sdk = (Resolve-Path -LiteralPath $WebView2Sdk).Path
$Core = Join-Path $Sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll'
$Forms = Join-Path $Sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
$Loader = Join-Path $Sdk 'build/native/x64/WebView2Loader.dll'
foreach ($Dependency in @($Core, $Forms, $Loader)) {
    if (!(Test-Path -LiteralPath $Dependency -PathType Leaf)) { throw "Missing WebView2 SDK file: $Dependency" }
}
if (Test-Path -LiteralPath (Join-Path $App.FullName 'runtime')) {
    throw "A fixed runtime is already staged. Move build/windows aside before rebuilding."
}

$WebArgs = @((Join-Path $PSScriptRoot 'build_web.py'), '--modules', $Modules,
    '--output', (Join-Path $App.FullName 'web'))
if ($ExifToolPackage) { $WebArgs += @('--exiftool-package', $ExifToolPackage) }
& $Python @WebArgs
if ($LASTEXITCODE) { throw "Web build failed ($LASTEXITCODE)" }
Copy-Item -LiteralPath (Join-Path $Project 'assets/VinPhoto.ico') -Destination $App.FullName
$Guide = Get-ChildItem -LiteralPath (Join-Path $Project 'docs') -Filter '*.txt' -File
Copy-Item -LiteralPath $Guide.FullName -Destination $App.FullName
Copy-Item -LiteralPath (Join-Path $Project 'windows/App.config') -Destination (Join-Path $App.FullName 'VinPhoto.exe.config')
Copy-Item -LiteralPath $Core, $Forms, $Loader -Destination $App.FullName
foreach ($Name in @('LICENSE.txt', 'LICENSE', 'license.md')) {
    $Notice = Join-Path $Sdk $Name
    if (Test-Path -LiteralPath $Notice -PathType Leaf) {
        Copy-Item -LiteralPath $Notice -Destination (Join-Path $App.FullName 'WebView2-SDK-LICENSE.txt')
        break
    }
}

$Compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$Exe = Join-Path $App.FullName 'VinPhoto.exe'
$Icon = Join-Path $App.FullName 'VinPhoto.ico'
$CompilerArgs = @('/nologo', '/optimize+', '/codepage:65001', '/target:winexe', '/platform:x64',
    "/out:$Exe", "/win32icon:$Icon", "/reference:$Core", "/reference:$Forms",
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    (Join-Path $Project 'windows/VinPhoto.cs'))
& $Compiler @CompilerArgs
if ($LASTEXITCODE) { throw "Windows compilation failed ($LASTEXITCODE)" }

if ($FixedRuntime) {
    $Runtime = (Resolve-Path -LiteralPath $FixedRuntime).Path
    if (!(Test-Path -LiteralPath (Join-Path $Runtime 'msedgewebview2.exe'))) {
        throw "Supply a Microsoft Fixed Version WebView2 Runtime folder containing msedgewebview2.exe"
    }
    Set-Content -LiteralPath (Join-Path $App.FullName '.vinphoto-install') -Value 'VinPhoto.Windows.1.0' -Encoding ascii
    Copy-Item -LiteralPath $Runtime -Destination (Join-Path $App.FullName 'runtime') -Recurse
    & $Python (Join-Path $Project 'windows/make_installer.py') $App.FullName $Build
    if ($LASTEXITCODE) { throw "NSIS definition generation failed ($LASTEXITCODE)" }
    & $MakeNsis (Join-Path $Build 'VinPhoto.nsi')
    if ($LASTEXITCODE) { throw "NSIS failed ($LASTEXITCODE)" }
}
Write-Output $Exe
