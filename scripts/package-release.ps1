$ErrorActionPreference = "Stop"

$workspacePath = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location -LiteralPath $workspacePath
try {
  & npm run verify:release
  if ($LASTEXITCODE -ne 0) { throw "Release validation failed; no package was created." }
  if ($env:PREVIOUS_DIST) {
    & npm run verify:upgrade
    if ($LASTEXITCODE -ne 0) { throw "Upgrade validation failed." }
  }
  & node scripts/verify-build.mjs
  if ($LASTEXITCODE -ne 0) { throw "Extension contents validation failed." }
} finally {
  Pop-Location
}
$distPath = (Resolve-Path (Join-Path $workspacePath "dist")).Path
$archivePath = Join-Path $workspacePath "dist.zip"
$hashPath = Join-Path $workspacePath "dist.zip.sha256"
$manifest = Get-Content -Raw (Join-Path $distPath "manifest.json") | ConvertFrom-Json

$temporaryArchive = Join-Path ([IO.Path]::GetTempPath()) ("api-mock-" + [guid]::NewGuid() + ".zip")
try {
  Compress-Archive -Path (Join-Path $distPath "*") -DestinationPath $temporaryArchive -CompressionLevel Optimal
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($temporaryArchive)
  try {
    $files = @(Get-ChildItem -LiteralPath $distPath -File -Recurse)
    $entries = @($archive.Entries | Where-Object { $_.Name -ne "" })
    if ($entries.Count -ne $files.Count) { throw "Archive file count differs from tested dist." }
    foreach ($file in $files) {
      $relative = $file.FullName.Substring($distPath.Length + 1).Replace('\', '/')
      $entry = $entries | Where-Object { $_.FullName.Replace('\', '/') -eq $relative }
      if ($null -eq $entry) { throw "Missing archive entry: $relative" }
      $stream = $entry.Open()
      $memory = New-Object IO.MemoryStream
      try {
        $stream.CopyTo($memory)
        $expected = [Convert]::ToBase64String([IO.File]::ReadAllBytes($file.FullName))
        if ([Convert]::ToBase64String($memory.ToArray()) -ne $expected) { throw "Archive content mismatch: $relative" }
      } finally { $memory.Dispose(); $stream.Dispose() }
    }
  } finally { $archive.Dispose() }
  Move-Item -LiteralPath $temporaryArchive -Destination $archivePath -Force
} finally {
  if (Test-Path -LiteralPath $temporaryArchive) {
    Remove-Item -LiteralPath $temporaryArchive -Force
  }
}

$sha256 = [Security.Cryptography.SHA256]::Create()
$archiveStream = [IO.File]::OpenRead($archivePath)
try {
  $hashBytes = $sha256.ComputeHash($archiveStream)
  $hash = -join ($hashBytes | ForEach-Object { $_.ToString("X2") })
} finally {
  $archiveStream.Dispose()
  $sha256.Dispose()
}
[IO.File]::WriteAllText($hashPath, "$hash  dist.zip`n", [Text.UTF8Encoding]::new($false))
Write-Output "Created dist.zip for v$($manifest.version)"
Write-Output "SHA256 $hash"
