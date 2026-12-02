param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $Archive).Path
$scratch = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = Join-Path $scratch ('rd-package-' + [guid]::NewGuid())
$originalPath = $env:PATH
$originalPort = $env:PORT
$originalHost = $env:HOST
$listener = $null
$standalone = $null
$standaloneStarted = $false

function Wait-ForLauncherAddress([Diagnostics.Process]$Process) {
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  $lines = [Collections.Generic.List[string]]::new()
  $pending = $Process.StandardOutput.ReadLineAsync()
  while ([DateTime]::UtcNow -lt $deadline) {
    if (!$pending.Wait(100)) { continue }
    $line = $pending.GetAwaiter().GetResult()
    if ($null -eq $line) { break }
    $lines.Add($line)
    if ($line -match '^Rejected Draft Simulator UI: (http://[^ ]+)$') { return $Matches[1] }
    $pending = $Process.StandardOutput.ReadLineAsync()
  }
  throw "Start Simulator did not report an address. $($lines -join ' ')"
}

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
  $standalone = New-Object Diagnostics.Process
  $standalone.StartInfo.FileName = Join-Path $env:SystemRoot 'system32/cmd.exe'
  $standalone.StartInfo.Arguments = '/d /c "Start Simulator.cmd"'
  $standalone.StartInfo.WorkingDirectory = $testRoot
  $standalone.StartInfo.UseShellExecute = $false
  $standalone.StartInfo.CreateNoWindow = $true
  $standalone.StartInfo.RedirectStandardInput = $true
  $standalone.StartInfo.RedirectStandardOutput = $true
  $standaloneStarted = $standalone.Start()
  if (!$standaloneStarted) { throw 'Could not start the standalone launcher.' }
  $standalone.StandardInput.Close()
  $standaloneAddress = Wait-ForLauncherAddress $standalone
  & (Join-Path $testRoot 'scripts/launcher-status.ps1') -SmokeTest -StandaloneAddress $standaloneAddress
  if ($standalone.HasExited) { throw 'Start Simulator exited when the status window closed.' }
} finally {
  if ($standalone) {
    if ($standaloneStarted -and !$standalone.HasExited) {
      # Stop only the packaged server launched by this command window.
      $ownedServers = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($standalone.Id) AND Name = 'node.exe'"
      foreach ($owned in $ownedServers) {
        $server = Get-Process -Id $owned.ProcessId -ErrorAction SilentlyContinue
        if ($server) { $server.Kill(); $server.WaitForExit() }
      }
      if (!$standalone.WaitForExit(3000)) { $standalone.Kill(); $standalone.WaitForExit() }
    }
    $standalone.Dispose()
  }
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
