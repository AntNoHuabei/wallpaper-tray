$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$src = Join-Path $PSScriptRoot 'Program.cs'
$out = Join-Path $PSScriptRoot 'WallpaperTray.exe'

& $csc /nologo /target:winexe /platform:x64 /optimize+ /utf8output `
    /r:System.Windows.Forms.dll `
    /r:System.Drawing.dll `
    /r:System.Web.Extensions.dll `
    /out:$out `
    $src

if ($LASTEXITCODE -ne 0) {
    throw "Compilation failed with exit code $LASTEXITCODE"
}

$fi = Get-Item $out
Write-Output ("Built successfully: " + $fi.FullName + " (" + [Math]::Round($fi.Length / 1024, 1) + " KB)")
