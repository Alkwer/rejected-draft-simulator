param([switch]$SmokeTest, [string]$StandaloneAddress)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime = Join-Path $root 'runtime/node.exe'
if (!(Test-Path -LiteralPath $runtime)) { $runtime = (Get-Command node.exe -ErrorAction Stop).Source }

$form = New-Object Windows.Forms.Form
$form.Text = 'Rejected Draft Simulator'
$form.Size = New-Object Drawing.Size(720,440)
$form.MinimumSize = New-Object Drawing.Size(480,300)
$form.StartPosition = 'CenterScreen'
$panel = New-Object Windows.Forms.FlowLayoutPanel
$panel.Dock = 'Top'
$panel.AutoSize = $true
$url = New-Object Windows.Forms.TextBox
$url.ReadOnly = $true
$url.Width = 260
$url.AccessibleName = 'Simulator address'
$open = New-Object Windows.Forms.Button
$open.Text = 'Open browser'
$open.AutoSize = $true
$open.Enabled = $false
$stop = New-Object Windows.Forms.Button
$stop.Text = 'Stop server'
$stop.AutoSize = $true
$restart = New-Object Windows.Forms.Button
$restart.Text = 'Restart'
$restart.AutoSize = $true
$panel.Controls.AddRange(@($url,$open,$stop,$restart))
$logs = New-Object Windows.Forms.TextBox
$logs.Dock = 'Fill'
$logs.Multiline = $true
$logs.ReadOnly = $true
$logs.ScrollBars = 'Both'
$logs.AccessibleName = 'Server log'
$form.Controls.AddRange(@($logs,$panel))
$process = New-Object Diagnostics.Process
$process.StartInfo.FileName = $runtime
$process.StartInfo.Arguments = '"src/dev-server.js"'
$process.StartInfo.WorkingDirectory = $root
$process.StartInfo.UseShellExecute = $false
$process.StartInfo.CreateNoWindow = $true
$process.StartInfo.RedirectStandardInput = $true
$process.StartInfo.RedirectStandardOutput = $true
$process.StartInfo.RedirectStandardError = $true
$process.StartInfo.EnvironmentVariables['SIMULATOR_EXIT_ON_STDIN_EOF'] = '1'
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 150
$state = @{ streams = @(); address = $null }
function Update-Log {
  foreach ($s in $state.streams) {
    while ($null -ne $s.task -and $s.task.IsCompleted) {
      $line = $s.task.GetAwaiter().GetResult()
      if ($null -eq $line) { $s.task = $null; break }
      $logs.AppendText($line + [Environment]::NewLine)
      if ($logs.TextLength -gt 32768) {
        $logs.Text = $logs.Text.Substring($logs.TextLength - 24576)
        $logs.SelectionStart = $logs.TextLength
        $logs.ScrollToCaret()
      }
      if ($line -match '^Rejected Draft Simulator UI: (http://[^ ]+)$') {
        $state.address = $Matches[1]
        $url.Text = $state.address
        $open.Enabled = $true
      }
      $s.task = $s.reader.ReadLineAsync()
    }
  }
  if ($process.HasExited) {
    $stop.Enabled = $false
    $open.Enabled = $false
    $form.Text = "Rejected Draft Simulator - stopped ($($process.ExitCode))"
  }
}
function Stop-OwnedServer {
  if ($process.HasExited) { return }
  try { $process.StandardInput.Close() } catch {}
  if ($process.WaitForExit(3500)) { return }
  try { & taskkill.exe /PID $process.Id /T /F 2>$null | Out-Null } catch {}
  if (!$process.HasExited) {
    try { $process.Kill() } catch {}
    $process.WaitForExit()
  }
}
function Start-OwnedServer {
  $state.address = $null
  $url.Text = 'Starting...'
  $open.Enabled = $false
  $stop.Enabled = $true
  $form.Text = 'Rejected Draft Simulator'
  if (!$process.Start()) { throw 'Could not start the simulator.' }
  $state.streams = @(foreach ($reader in @($process.StandardOutput,$process.StandardError)) {
    @{ reader = $reader; task = $reader.ReadLineAsync() }
  })
}
function Wait-ForAddress {
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  while (!$state.address -and !$process.HasExited -and [DateTime]::UtcNow -lt $deadline) {
    Update-Log
    Start-Sleep -Milliseconds 100
  }
  Update-Log
  if (!$state.address) { throw "No address reported. Exit code $(if ($process.HasExited) { $process.ExitCode } else { 'running' }). $($logs.Text)" }
}
function Assert-StandaloneServer {
  if (!$StandaloneAddress) { return }
  $health = Invoke-RestMethod ($StandaloneAddress + '/api/health') -TimeoutSec 5
  if ($health.service -ne 'rejected-draft-simulator') { throw 'Start Simulator no longer serves its original address.' }
}
$restart.Add_Click({ Stop-OwnedServer; Update-Log; Start-OwnedServer })
$open.Add_Click({ if ($state.address) { Start-Process $state.address } })
$stop.Add_Click({ Stop-OwnedServer; Update-Log })
$timer.Add_Tick({ Update-Log })
try {
  Start-OwnedServer
  if ($SmokeTest) {
    Wait-ForAddress
    if (([uri]$state.address).Port -eq [int]$env:PORT) { throw 'Expected a free fallback port.' }
    if ($state.address -eq $StandaloneAddress) { throw 'The status window must own a separate server.' }
    Assert-StandaloneServer
    Stop-OwnedServer
    Update-Log
    Assert-StandaloneServer
    Start-OwnedServer
    Wait-ForAddress
    $health = Invoke-RestMethod ($state.address + '/api/health') -TimeoutSec 5
    if ($health.service -ne 'rejected-draft-simulator') { throw 'Unrecognized server.' }
    $catalog = Invoke-RestMethod ($state.address + '/api/sketch-library') -TimeoutSec 10
    if (!$catalog.ok) { throw 'Packaged catalog failed to load.' }
    Stop-OwnedServer
    Update-Log
    if ($open.Enabled -or $stop.Enabled) { throw 'Incorrect stopped state.' }
    Assert-StandaloneServer
    Write-Output ("Verified " + $state.address + " using " + $health.runtime)
    if ($StandaloneAddress) { Write-Output ("Verified Start Simulator still served " + $StandaloneAddress + " after both stops.") }
  } else {
    $timer.Start()
    [void]$form.ShowDialog()
  }
} finally {
  $timer.Stop()
  if ($state.streams.Count) { Stop-OwnedServer }
  $process.Dispose()
  $timer.Dispose()
  $form.Dispose()
}
