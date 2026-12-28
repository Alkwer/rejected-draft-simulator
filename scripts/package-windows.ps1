param(
  [string]$OutputPath,
  [string]$RuntimeArchive
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = '24.24.0'
$expected = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$distribution = "node-v$version-win-x64"
if (!$OutputPath) { $OutputPath = Join-Path $root ".local/packages/Rejected-Draft-Simulator-win-x64.zip" }
$destination = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $destination) { throw "Package already exists at $destination. Choose another output path." }
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
$staging = "$destination.$([guid]::NewGuid()).tmp"
$download = $null
Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
  if (!$RuntimeArchive) {
    $download = [IO.Path]::GetTempFileName()
    Invoke-WebRequest "https://nodejs.org/dist/v$version/$distribution.zip" -UseBasicParsing -OutFile $download
    $RuntimeArchive = $download
  }
  if ((Get-FileHash -LiteralPath $RuntimeArchive -Algorithm SHA256).Hash -ne $expected) {
    throw 'The Windows Node runtime does not match the pinned official SHA-256.'
  }
  $zip = [IO.Compression.ZipFile]::Open($staging, 'Create')
  try {
    $files = @('Start Simulator.cmd', 'Simulator Status.cmd', 'scripts/launcher-status.ps1', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
      'fixtures/sketch-snapshots.json', 'fixtures/sketch-snapshots-v0978.json', 'fixtures/sketch-snapshots-v09773.json',
      'fixtures/engine-parity.json', 'fixtures/native-suite.json', 'scripts/check-engine-parity.js',
      'scripts/engine-parity/game.mjs', 'scripts/engine-parity/model.mjs', 'scripts/engine-parity/production-scenarios.mjs',
      'data/steam-catalog.json', 'data/metadata.json', 'data/game-versions.json', 'data/artistLinks.js')
    # Package the committed sources so local scratch files in these folders never ship.
    $tracked = $null
    if (Get-Command git -ErrorAction SilentlyContinue) {
      try { $tracked = @(git -C $root ls-files -- src web companion 2>$null) } catch { $tracked = $null }
      if ($LASTEXITCODE -ne 0) { $tracked = $null }
    }
    if ($tracked) { $files += $tracked }
    else {
      foreach ($folder in @('src','web','companion')) {
        foreach ($file in Get-ChildItem -LiteralPath (Join-Path $root $folder) -File -Recurse) {
          $files += $file.FullName.Substring($root.Length + 1).Replace('\','/')
        }
      }
    }
    foreach ($name in $files) {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root $name), $name)
    }
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root 'docs/windows-portable.md'), 'README.md')
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
    $manifest.PSObject.Properties.Remove('devDependencies')
    $manifest.scripts = [ordered]@{ dev = 'node src/dev-server.js'; simulate = 'node src/cli.js'; 'update-data' = 'node src/update-data.js' }
    $writer = [IO.StreamWriter]::new($zip.CreateEntry('package.json').Open(), [Text.UTF8Encoding]::new($false))
    try { $writer.Write(($manifest | ConvertTo-Json -Depth 8)) } finally { $writer.Dispose() }
    $runtime = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $RuntimeArchive).Path)
    try {
      foreach ($name in @('node.exe','LICENSE')) {
        $src = $runtime.GetEntry("$distribution/$name").Open()
        try {
          $dst = $zip.CreateEntry("runtime/$name").Open()
          try { $src.CopyTo($dst) } finally { $dst.Dispose() }
        } finally { $src.Dispose() }
      }
    } finally { $runtime.Dispose() }
  } finally { $zip.Dispose() }
  [IO.File]::Move($staging, $destination)
  Write-Output $destination
} finally {
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging }
  if ($download -and (Test-Path -LiteralPath $download)) { Remove-Item -LiteralPath $download }
}
