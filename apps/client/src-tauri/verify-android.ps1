param(
  [string]$Apk = "$PSScriptRoot\gen\android\app\build\outputs\apk\universal\debug\app-universal-debug.apk"
)
$ErrorActionPreference = 'Stop'
$Apk = (Resolve-Path -LiteralPath $Apk).Path
$tools = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
$readelf = Join-Path $env:NDK_HOME 'toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-readelf.exe'
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Apk).Hash
$unpacked = Join-Path $PSScriptRoot ("target\unpacked-" + $hash.Substring(0,12) + "-" + [guid]::NewGuid().ToString("N").Substring(0,6))
$versionName = (Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot\tauri.conf.json" | ConvertFrom-Json).version
# A literal Gradle override takes precedence over Tauri's generated property.
$gradleCode = Select-String -LiteralPath "$PSScriptRoot\gen\android\app\build.gradle.kts" -Pattern '^\s*versionCode\s*=\s*(\d+)\s*$' | Select-Object -First 1
if ($gradleCode) {
  $versionCode = $gradleCode.Matches[0].Groups[1].Value
} else {
  $property = Select-String -LiteralPath "$PSScriptRoot\gen\android\app\tauri.properties" -Pattern '^tauri\.android\.versionCode\s*=\s*(\d+)\s*$' | Select-Object -First 1
  if (!$property) { throw 'Missing Android versionCode' }
  $versionCode = $property.Matches[0].Groups[1].Value
}
if (!$versionName) { throw 'Missing Tauri version' }
$metadata = & "$tools\aapt.exe" dump badging $Apk
$expected = "name='com.powlshaw.app' versionCode='$versionCode' versionName='$versionName'"
if ($LASTEXITCODE -ne 0 -or !$metadata[0].Contains($expected) -or $metadata -notcontains "targetSdkVersion:'36'") { throw "Unexpected APK metadata, expected $expected" }
$metadata | Select-String '^(package:|targetSdkVersion:|native-code:)'
Add-Type -AssemblyName System.IO.Compression.FileSystem
# Release builds can contain both res/2F.xml and res/2f.xml. Keep every
# entry for the scanner without overwriting on case-insensitive volumes.
$archive = [IO.Compression.ZipFile]::OpenRead($Apk)
try {
  $root = [IO.Path]::GetFullPath($unpacked) + '\'
  $index = 0
  foreach ($entry in $archive.Entries) {
    if (!$entry.Name) { continue }
    $dest = [IO.Path]::GetFullPath((Join-Path $root $entry.FullName))
    if (!$dest.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid APK path' }
    if (Test-Path -LiteralPath $dest) {
      if (!$entry.FullName.StartsWith('res/')) { throw "Duplicate entry $dest" }
      $index++
      $dest = Join-Path $root ("res-collisions\$index" + [IO.Path]::GetExtension($dest))
    }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest)
  }
} finally {
  $archive.Dispose()
}
Write-Output "APK $Apk SHA256 $hash"
Write-Output "Extracted $unpacked"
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