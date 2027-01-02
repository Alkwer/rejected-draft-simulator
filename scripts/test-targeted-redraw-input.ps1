param(
    [string] $BrowserExe = "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe"
)

$ErrorActionPreference = 'Stop'
$browser = (Resolve-Path -LiteralPath $BrowserExe).Path
$browserName = [IO.Path]::GetFileNameWithoutExtension($browser)
if (@(Get-Process -Name $browserName -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -eq $browser
}).Count) {
    throw 'Select a Chromium executable without another active window for this test.'
}

$adapter = Join-Path $PSScriptRoot '..\src\windows-targeted-redraw.ps1'
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$testRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testDir = Join-Path $testRoot ('rd-targeted-redraw-test-' + [Guid]::NewGuid().ToString('N'))
[void] [IO.Directory]::CreateDirectory($testDir)
$process = $null
$worker = $null
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$targetCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, 'target')

function Assert-Equal($Actual, $Expected, [string] $Check) {
    if ($Actual -ne $Expected) {
        throw "$Check expected '$Expected', observed '$Actual'."
    }
}

function Test-FixtureReady([IntPtr] $Handle) {
    if ($Handle -eq [IntPtr]::Zero) { return $false }
    try {
        $button = [Windows.Automation.AutomationElement]::FromHandle($Handle).FindFirst(
            [Windows.Automation.TreeScope]::Descendants, $targetCondition)
        return $null -ne $button -and !$button.Current.IsOffscreen
    } catch [Windows.Automation.ElementNotAvailableException] {
        return $false
    }
}

function Start-Fixture([string] $File, [string] $ProfileName) {
    $profileDir = Join-Path $testDir $ProfileName
    $address = [Uri]::new($File).AbsoluteUri
    $started = Start-Process -FilePath $browser -ArgumentList @(
        "--user-data-dir=`"$profileDir`"", "--app=$address", '--no-first-run',
        '--disable-background-networking', '--force-renderer-accessibility',
        # A hidden window counts as occluded, and Chromium then withholds its accessibility tree.
        '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'
    ) -WindowStyle Hidden -PassThru

    # Chromium shows its window before the page reaches the accessibility tree, which takes longer on a busy machine.
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 100
        $started.Refresh()
        if ($started.HasExited) { throw 'The test Chromium process exited before opening its fixture.' }
        if (Test-FixtureReady $started.MainWindowHandle) { return $started }
    } while ($deadline.ElapsedMilliseconds -lt 30000)
    if ($started.MainWindowHandle -eq [IntPtr]::Zero) { throw 'Chromium did not open the isolated fixture window.' }
    throw 'Chromium did not expose the fixture page to accessibility tools.'
}

function Stop-Fixture($Started) {
    if ($null -ne $Started -and !$Started.HasExited) {
        [void] $Started.CloseMainWindow()
        if (!$Started.WaitForExit(3000)) { $Started.Kill(); $Started.WaitForExit() }
    }
}

function Test-Adapter([int] $ExitCode, [string[]] $Arguments, [string] $ExpectedMinimums = '0,23,12,1,0') {
    $ErrorActionPreference = 'Continue'
    $output = & $shell -NoProfile -File $adapter -ExpectedExe $browser -Minimums $ExpectedMinimums @Arguments 2>&1
    Assert-Equal $LASTEXITCODE $ExitCode "Adapter ($($Arguments -join ' ')): $output"
    if ($ExitCode -eq 0) { return ($output | ConvertFrom-Json) }
    return ($output -join ' ')
}

# The simulator keeps one adapter running and sends it a JSON request per line.
function Start-PersistentAdapter {
    $info = [Diagnostics.ProcessStartInfo]::new($shell)
    $info.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$adapter`" -Persistent -ExpectedExe `"$browser`""
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    return [Diagnostics.Process]::Start($info)
}

function Send-Persistent($Worker, [hashtable] $Request) {
    $Worker.StandardInput.WriteLine(($Request | ConvertTo-Json -Compress))
    $Worker.StandardInput.Flush()
    $read = $Worker.StandardOutput.ReadLineAsync()
    if (!$read.Wait(15000)) { throw "The persistent adapter did not answer $($Request.action)." }
    if ($null -eq $read.Result) { throw "The persistent adapter exited: $($Worker.StandardError.ReadToEnd())" }
    $reply = $read.Result | ConvertFrom-Json
    if ($reply.ok -and $reply.result -is [Array]) { throw "The persistent adapter answered $($Request.action) with an array: $($read.Result)" }
    return $reply
}

try {
    $file = Join-Path $testDir 'redraw.html'
    @'
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"><title>Redraw adapter fixture</title>
  <style>
    .fixed { position: fixed; inset: 0; overflow-y: auto; background: #0008; }
    .confirmation-panel { margin: 1rem auto; padding: 1rem; width: 20rem; background: white; }
    .confirmation-spacer { height: 150vh; }
  </style>
</head>
<body>
<button id="unrelated">Redraw</button>
<main role="group">
  <span>ROUGH</span><input type="range"><input type="number" value="23">
  <span>FRAMED</span><input type="range"><input type="number" value="12">
  <span>OPUS</span><input type="range"><input type="number" value="1">
  <span>???</span><input type="range"><input type="number" value="0">
  <button id="target">TARGETED REDRAW</button>
</main>
<div role="group" id="summary">
  <div>REDRAW SUMMARY</div><span>#</span><span id="number">1234</span>
  <button id="close-redraw-summary-btn">Close</button>
</div>
<div class="fixed inset-0 z-[100] overflow-y-auto" id="confirmation" hidden>
  <div class="confirmation-panel" id="confirmation-panel">
    <h3>Redraw Confirmation</h3>
    <div class="confirmation-spacer" aria-hidden="true"></div>
    <div class="flex gap-3"><button id="cancel">Cancel</button><button id="confirm">Redraw</button></div>
  </div>
</div>
<script>
  const get = id => document.getElementById(id);
  const events = [];
  function record(event) {
    events.push(event);
    document.title = events.join(',');
  }
  function finish() {
    get('number').textContent = Number(get('number').textContent) + 1;
    get('summary').hidden = false;
  }
  get('unrelated').onclick = () => record('unrelated');
  get('cancel').onclick = () => record('cancel');
  get('confirmation').onclick = () => record('backdrop');
  get('confirmation-panel').onclick = event => event.stopPropagation();
  get('close-redraw-summary-btn').onclick = () => {
    record('close');
    get('summary').hidden = true;
  };
  get('target').onclick = () => {
    if (get('target').textContent === 'REDRAW WORLD') {
      record('world');
      get('target').textContent = 'STOP TARGETING';
      return;
    }
    record('targeted');
    if (get('number').textContent === '1234') {
      get('confirmation').hidden = false;
      const {top} = get('confirm').getBoundingClientRect();
      record(top >= innerHeight ? 'footer-offscreen' : 'footer-visible');
    } else {
      finish();
      for (const spinner of document.querySelectorAll('input[type=number]')) spinner.value = '0';
      get('target').textContent = 'REDRAW WORLD';
    }
  };
  get('confirm').onclick = () => {
    const {top} = get('confirm').getBoundingClientRect();
    record(top < innerHeight ? 'confirm' : 'confirm-offscreen');
    get('confirmation').hidden = true;
    finish();
  };
</script>
</body>
</html>
'@ | Set-Content -LiteralPath $file -Encoding UTF8
    $process = Start-Fixture $file 'profile'

    $first = Test-Adapter 0 @('-Action', 'Inspect')
    Assert-Equal $first.ready $true "Initial Inspect status ($($first.message))"
    Assert-Equal $first.summary 1234 'Initial summary number'
    Assert-Equal $first.pid $process.Id 'Initial process ID'
    $mismatch = Test-Adapter 1 @('-Action', 'Inspect') '0,1,12,1,0'
    Assert-Equal ($mismatch -match 'rarity minimums changed') $true 'Mismatched rarity guard'
    $wrongSummary = Test-Adapter 1 @('-Action', 'Advance', '-ExpectedPid', "$($first.pid)", '-ExpectedSummary', '9999')
    Assert-Equal ($wrongSummary -match 'summary changed') $true 'Mismatched summary guard'
    $process.Refresh()
    Assert-Equal ($process.MainWindowTitle -match '^Redraw adapter fixture') $true 'Rejected actions left the fixture intact'

    $advance = Test-Adapter 0 @('-Action', 'Advance', '-ExpectedPid', "$($first.pid)", '-ExpectedSummary', '1234', '-SkipConfirm', '0')
    Assert-Equal $advance.sent $true 'Advance with confirmation'
    $second = Test-Adapter 0 @('-Action', 'Inspect')
    Assert-Equal $second.summary 1235 'First newly displayed summary'
    $process.Refresh()
    Assert-Equal ($process.MainWindowTitle -match '^close,targeted,footer-offscreen,confirm$') $true 'Exact invocation and scroll order with confirmation'

    $advance = Test-Adapter 0 @('-Action', 'Advance', '-ExpectedPid', "$($first.pid)", '-ExpectedSummary', '1235', '-SkipConfirm', '1')
    Assert-Equal $advance.sent $true 'Advance with Skip Redraw Confirmation'
    $third = Test-Adapter 0 @('-Action', 'Inspect') '0,0,0,0,0'
    Assert-Equal $third.ready $true 'Redraw World with zero minimums'
    Assert-Equal $third.summary 1236 'Second newly displayed summary'
    $process.Refresh()
    Assert-Equal ($process.MainWindowTitle -match '^close,targeted,footer-offscreen,confirm,close,targeted$') $true 'Exact invocation order without confirmation'
    $wrongButton = Test-Adapter 1 @('-Action', 'Inspect')
    Assert-Equal ($wrongButton -match 'shows Redraw World with rarity minimums 0,0,0,0,0') $true 'Change to all-zero minimums guard'
    $advance = Test-Adapter 0 @('-Action', 'Advance', '-ExpectedPid', "$($first.pid)", '-ExpectedSummary', '1236', '-SkipConfirm', '1') '0,0,0,0,0'
    Assert-Equal $advance.sent $true 'Advance via Redraw World'
    $busy = Test-Adapter 0 @('-Action', 'Inspect') '0,0,0,0,0'
    Assert-Equal $busy.ready $false 'Native active-search guard'
    Assert-Equal ($busy.message -match 'still searching') $true 'Native active-search message'
    $process.Refresh()
    Assert-Equal ($process.MainWindowTitle -match '^close,targeted,footer-offscreen,confirm,close,targeted,close,world$') $true 'Exact invocation order via Redraw World'
    Stop-Fixture $process
    $process = $null

    # The persistent adapter must answer each request like the one-shot runs above, and survive command errors.
    $process = Start-Fixture $file 'profile-persistent'
    $worker = Start-PersistentAdapter
    $reply = Send-Persistent $worker @{ action = 'Inspect'; minimums = '0,23,12,1,0' }
    Assert-Equal $reply.ok $true "Persistent Inspect ($($reply.error))"
    Assert-Equal $reply.result.ready $true "Persistent Inspect status ($($reply.result.message))"
    Assert-Equal $reply.result.summary 1234 'Persistent initial summary number'
    Assert-Equal $reply.result.pid $process.Id 'Persistent process ID'
    $reply = Send-Persistent $worker @{ action = 'Inspect'; minimums = '0,1,12,1,0' }
    Assert-Equal $reply.ok $false 'Persistent mismatched rarity guard'
    Assert-Equal ($reply.error -match 'rarity minimums changed') $true "Persistent mismatched rarity message ($($reply.error))"
    $reply = Send-Persistent $worker @{ action = 'Redraw'; minimums = '0,23,12,1,0' }
    Assert-Equal ($reply.error -match 'Unsupported redraw action') $true "Persistent unsupported action ($($reply.error))"
    $reply = Send-Persistent $worker @{ action = 'Advance'; minimums = '0,23,12,1,0'; expectedPid = $process.Id; expectedSummary = 1234; skipConfirm = 0 }
    Assert-Equal $reply.result.sent $true "Persistent Advance with confirmation ($($reply.error))"
    $reply = Send-Persistent $worker @{ action = 'Inspect'; minimums = '0,23,12,1,0' }
    Assert-Equal $reply.result.summary 1235 'Persistent first newly displayed summary'
    $reply = Send-Persistent $worker @{ action = 'Advance'; minimums = '0,23,12,1,0'; expectedPid = $process.Id; expectedSummary = 1235; skipConfirm = 1 }
    Assert-Equal $reply.result.sent $true "Persistent Advance with Skip Redraw Confirmation ($($reply.error))"
    $reply = Send-Persistent $worker @{ action = 'Inspect'; minimums = '0,0,0,0,0' }
    Assert-Equal $reply.result.summary 1236 'Persistent second newly displayed summary'
    $process.Refresh()
    Assert-Equal ($process.MainWindowTitle -match '^close,targeted,footer-offscreen,confirm,close,targeted$') $true 'Persistent invocation order'
    $worker.StandardInput.Close()
    Assert-Equal $worker.WaitForExit(5000) $true 'Persistent adapter exits when its input closes'
    Assert-Equal $worker.ExitCode 0 "Persistent adapter exit code ($($worker.StandardError.ReadToEnd()))"
    $worker = $null
    Stop-Fixture $process
    $process = $null

    # Transient or unverified Redraw Summary must keep Inspect waiting instead of throwing, while Advance rejects it.
    $pendingFile = Join-Path $testDir 'pending-summary.html'
    @'
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Pending summary fixture</title></head>
<body>
<main role="group">
  <span>ROUGH</span><input type="range"><input type="number" value="0">
  <span>FRAMED</span><input type="range"><input type="number" value="0">
  <span>OPUS</span><input type="range"><input type="number" value="0">
  <span>???</span><input type="range"><input type="number" value="0">
  <button id="target">REDRAW WORLD</button>
</main>
<div role="group" id="summary">
  <div>REDRAW SUMMARY</div><span>#</span><span id="number"></span>
  <button id="close-redraw-summary-btn">Close</button>
</div>
</body></html>
'@ | Set-Content -LiteralPath $pendingFile -Encoding UTF8
    $process = Start-Fixture $pendingFile 'profile-pending'
    $pendingInspect = Test-Adapter 0 @('-Action', 'Inspect') '0,0,0,0,0'
    Assert-Equal $pendingInspect.ready $false 'Unverified summary Inspect stays waiting'
    Assert-Equal ($pendingInspect.message -match 'completed redraw summary') $true 'Unverified summary Inspect message'
    $pendingAdvance = Test-Adapter 1 @('-Action', 'Advance', '-ExpectedPid', "$($pendingInspect.pid)", '-ExpectedSummary', '1234') '0,0,0,0,0'
    Assert-Equal ($pendingAdvance -match 'no verified redraw number') $true 'Unverified summary Advance guard'
    Stop-Fixture $process
    $process = $null

    # Slider labels in a different order, or an unexpected slider, must not be read as rarities.
    $layouts = @{
        reordered = @('FRAMED', 'ROUGH', 'OPUS', '???')
        unexpected = @('ROUGH', 'FRAMED', 'SPEED', '???')
        repeated = @('RUGOSO', 'RUGOSO', 'OPUSOWY', '???')
    }
    foreach ($layout in $layouts.Keys) {
        $rows = ($layouts[$layout] | ForEach-Object { "  <span>$_</span><input type=`"range`"><input type=`"number`" value=`"0`">" }) -join "`n"
        $orderFile = Join-Path $testDir "order-$layout.html"
        @"
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Redraw order fixture</title></head>
<body>
<main role="group">
$rows
  <button id="target">TARGETED REDRAW</button>
</main>
</body></html>
"@ | Set-Content -LiteralPath $orderFile -Encoding UTF8
        $process = Start-Fixture $orderFile "profile-$layout"
        $orderError = Test-Adapter 1 @('-Action', 'Inspect') '0,0,0,0,0'
        Assert-Equal ($orderError -match 'expected order') $true "Rarity order guard ($layout)"
        Stop-Fixture $process
        $process = $null
    }
    # The order checks end with an expected adapter failure; the test itself succeeded.
    $global:LASTEXITCODE = 0
    'Windows redraw input test passed.'
} catch {
    Get-Process -Name $browserName -ErrorAction SilentlyContinue | Where-Object MainWindowHandle |
        Select-Object Id, Path, MainWindowTitle | Out-Host
    throw
} finally {
    if ($null -ne $worker -and !$worker.HasExited) { $worker.Kill(); [void] $worker.WaitForExit(3000) }
    Stop-Fixture $process
    $resolved = (Resolve-Path -LiteralPath $testDir).Path
    if ((Split-Path -Parent $resolved) -eq $testRoot.TrimEnd('\') -and
        (Split-Path -Leaf $resolved) -match '^rd-targeted-redraw-test-[0-9a-f]{32}$') {
        # Chromium helpers outlive the closed window and hold profile files for a moment.
        $cleanup = [Diagnostics.Stopwatch]::StartNew()
        do {
            Get-CimInstance Win32_Process -Filter "Name='$browserName.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and $_.CommandLine.Contains($resolved) } |
                ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
            Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $resolved) { Start-Sleep -Milliseconds 250 }
        } while ((Test-Path -LiteralPath $resolved) -and $cleanup.ElapsedMilliseconds -lt 10000)
        if (Test-Path -LiteralPath $resolved) { Write-Warning "Could not remove the test profile $resolved." }
    }
}
