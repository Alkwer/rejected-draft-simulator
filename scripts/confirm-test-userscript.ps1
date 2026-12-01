param([Parameter(Mandatory)][int]$TestBrowserProcess)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$ui = [Windows.Automation.AutomationElement]
$tree = [Windows.Automation.TreeScope]
$windowFilter = New-Object Windows.Automation.PropertyCondition($ui::ProcessIdProperty, $TestBrowserProcess)
$buttons = New-Object Windows.Automation.PropertyCondition($ui::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
$deadline = [DateTime]::UtcNow.AddSeconds(35)
$seen = New-Object 'System.Collections.Generic.HashSet[string]'
while ([DateTime]::UtcNow -lt $deadline) {
  $windows = $ui::RootElement.FindAll($tree::Children, $windowFilter)
  foreach ($window in $windows) {
    [void]$seen.Add($window.Current.Name)
    foreach ($button in $window.FindAll($tree::Descendants, $buttons)) {
      [void]$seen.Add($button.Current.Name)
      if ($button.Current.IsEnabled -and $button.Current.Name -match '^(Confirm installation|Install|Confirm reinstall|Zainstaluj|Potwierd. instalacj.|Potwierd. ponown. instalacj.)(\s*\(Ctrl[-+]Enter\))?$') {
        $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        exit 0
      }
    }
  }
  Start-Sleep -Milliseconds 250
}
throw "Install button missing from disposable Firefox ($TestBrowserProcess). Its controls: $($seen -join ', ')"
