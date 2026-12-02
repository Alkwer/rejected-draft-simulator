param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $Archive).Path
$scratch = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = Join-Path $scratch ('rd-package-' + [guid]::NewGuid())
$originalPath = $env:PATH
$originalPort = $env:PORT
$originalHost = $env:HOST
$listener = $null
try {
  Expand-Archive -LiteralPath $package -DestinationPath $testRoot
  $readme = Get-Content -Raw -LiteralPath (Join-Path $testRoot 'README.md')
  foreach ($match in [regex]::Matches($readme, '\]\(([^)#]+)\)')) {
    if (!(Test-Path -LiteralPath (Join-Path $testRoot $match.Groups[1].Value))) { throw "Missing help target $($match.Groups[1].Value)" }
  }
  $manifest = Get-Content -Raw -LiteralPath (Join-Path $testRoot 'package.json') | ConvertFrom-Json
  foreach ($script in $manifest.scripts.PSObject.Properties) {
    if ($script.Value -notmatch '^node (src/[\w-]+\.js)$' -or !(Test-Path -LiteralPath (Join-Path $testRoot $Matches[1]))) { throw "Missing command $($script.Name)" }
  }
  $env:PATH = "$env:SystemRoot\system32;$env:SystemRoot"
  $env:HOST = '127.0.0.1'
  if (Get-Command node.exe -ErrorAction SilentlyContinue) { throw 'Smoke test requires Node to be absent from PATH.' }
  $listener = New-Object Net.Sockets.TcpListener([net.IPAddress]::Loopback, 0)
  $listener.Start()
  $env:PORT = [string]$listener.LocalEndpoint.Port
  & (Join-Path $testRoot 'scripts/launcher-status.ps1') -SmokeTest
} finally {
  if ($listener) { $listener.Stop() }
  $env:PATH = $originalPath
  $env:PORT = $originalPort
  $env:HOST = $originalHost
  if (Test-Path -LiteralPath $testRoot) {
    $absolute = (Resolve-Path -LiteralPath $testRoot).Path
    if ([IO.Path]::GetDirectoryName($absolute).TrimEnd('\') -ne $scratch.TrimEnd('\') -or
        [IO.Path]::GetFileName($absolute) -notmatch '^rd-package-[0-9a-f-]{36}$') { throw 'Unexpected temporary package path.' }
    Remove-Item -LiteralPath $absolute -Recurse -Force
  }
}
