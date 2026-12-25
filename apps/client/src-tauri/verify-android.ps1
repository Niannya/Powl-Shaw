param(
  [string]$Apk = "$PSScriptRoot\gen\android\app\build\outputs\apk\universal\debug\app-universal-debug.apk"
)
$ErrorActionPreference = 'Stop'
$Apk = (Resolve-Path -LiteralPath $Apk).Path
$tools = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
$readelf = Join-Path $env:NDK_HOME 'toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-readelf.exe'
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Apk).Hash
$unpacked = Join-Path $PSScriptRoot ("target\unpacked-" + $hash.Substring(0,12) + "-" + [guid]::NewGuid().ToString("N").Substring(0,6))
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($Apk, $unpacked)
Write-Output "APK $Apk SHA256 $hash"
Write-Output "Extracted $unpacked"
$metadata = & "$tools\aapt.exe" dump badging $Apk
if ($LASTEXITCODE -ne 0 -or $metadata[0] -notmatch "name='com\.powlshaw\.app' versionCode='30000' versionName='3\.0\.0'" -or $metadata -notcontains "targetSdkVersion:'36'") { throw 'Unexpected APK metadata' }
$metadata | Select-String '^(package:|targetSdkVersion:|native-code:)'
foreach ($abi in 'arm64-v8a','x86_64') {
  $files = @(Get-ChildItem -LiteralPath "$unpacked\lib\$abi" -Recurse -Filter '*.so' -File)
  if (!$files.Count) { throw "Missing $abi" }
  foreach ($so in $files) {
    $segments = & $readelf -lW $so.FullName
    if ($LASTEXITCODE) { throw "readelf failed $so" }
    $loads = @($segments | Where-Object { $_ -match '^\s*LOAD\s' })
    if (!$loads.Count) { throw "Missing LOAD segments $so" }
    foreach ($load in $loads) {
      $align = ($load.Trim() -split '\s+')[-1]
      if ($align -notmatch '^0x[0-9a-fA-F]+$' -or [Convert]::ToInt64($align,16) -lt 16384) { throw "Bad alignment $so $load" }
      Write-Output "$abi $($so.Name) LOAD $align"
    }
  }
}
$log = "$unpacked-zipalign.log"
& "$tools\zipalign.exe" -c -P 16 -v 4 $Apk > $log
if ($LASTEXITCODE) { throw "zipalign failed $log" }
Get-Content $log -Tail 1
$signature = & "$tools\apksigner.bat" verify --verbose $Apk
$signature | Select-Object -First 6
if ($LASTEXITCODE) { throw 'signature verification failed' }
node "$PSScriptRoot\..\..\..\scripts\verify-v3-zero-demo.mjs" $unpacked
if ($LASTEXITCODE) { throw 'zero-demo failed' }