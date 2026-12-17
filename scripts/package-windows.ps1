# Build a self-contained Windows app. Prior releases stay put except this RID's outputs.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $root
$arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
$rid = if ($arch -eq 'Arm64') { 'win-arm64' } else { 'win-x64' }
$out = Join-Path $root "dist/Promptly-windows-$rid"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
dotnet publish (Join-Path $root 'windows/Promptly.csproj') -c Release -r $rid --self-contained true -o $out
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$editor = Join-Path $out 'editor'
New-Item -ItemType Directory -Path $editor | Out-Null
Copy-Item (Join-Path $root 'windows/index.html') (Join-Path $editor 'index.html')
foreach ($name in @('desktop.js', 'review.js', 'review-ui.js')) {
  Copy-Item (Join-Path $root "macos/$name") (Join-Path $editor $name)
}
foreach ($name in @('storage.js', 'providers.js', 'quality.js', 'popup.js', 'editor.css')) {
  Copy-Item (Join-Path $root $name) (Join-Path $editor $name)
}
Copy-Item (Join-Path $root 'LICENSE') (Join-Path $out 'LICENSE')
$zip = Join-Path $root "dist/Promptly-windows-$rid.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path (Join-Path $out '*') -DestinationPath $zip
Write-Output $out
Write-Output $zip
