param(
    [ValidateSet('Inspect', 'Advance', 'InspectAudit', 'SetAudit')]
    [string] $Action,
    [Parameter(Mandatory = $true)]
    [string] $ExpectedExe,
    [ValidatePattern('^$|^\d+(,\d+){4}$')]
    [string] $Minimums = '',
    [int] $ExpectedPid = 0,
    [int] $ExpectedAudit = 0,
    [int] $NewAudit = 0,
    [int] $AuditMax = 0,
    [int] $ExpectedSummary = 0,
    [ValidateSet(0, 1)]
    [int] $SkipConfirm = 0,
    [switch] $Persistent
)

$ErrorActionPreference = 'Stop'

function New-LabelSet([string[]] $Labels) {
    $set = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($label in $Labels) { [void] $set.Add($label) }
    return ,$set
}

function New-NameOrCondition([string[]] $Names, $ControlType) {
    $nameConditions = @(foreach ($name in $Names) {
        [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::NameProperty,
            $name,
            [Windows.Automation.PropertyConditionFlags]::IgnoreCase
        )
    })
    $condition = if ($nameConditions.Count -eq 1) {
        $nameConditions[0]
    } else {
        [Windows.Automation.OrCondition]::new([Windows.Automation.Condition[]] $nameConditions)
    }
    if ($null -ne $ControlType) {
        $condition = [Windows.Automation.AndCondition]::new(
            $condition,
            [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::ControlTypeProperty, $ControlType)
        )
    }
    return $condition
}

function Find-Elements($Root, $Property, $Value, $ControlType, [switch] $IncludeOffscreen) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        $Property, $Value, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
    if ($null -ne $ControlType) {
        $condition = [Windows.Automation.AndCondition]::new($condition,
            [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::ControlTypeProperty, $ControlType))
    }
    foreach ($element in $Root.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($IncludeOffscreen -or !$element.Current.IsOffscreen) { $element }
    }
}

$TargetedButtonLabels = @('Targeted Redraw', 'Przelosowanie celowane', 'Gezieltes Neuzeichnen', 'Retirage ciblé', 'Redibujo dirigido', 'Redesenhamento direcionado', 'ターゲット再描画', '타겟 리드로우', '定向重绘')
$RedrawWorldLabels = @('Redraw World', 'Przelosuj świat', 'Welt neu zeichnen', 'Redessiner le monde', 'Redibujar mundo', 'Redesenhar mundo', '世界を再描画', '세계 다시 그리기', '重绘世界')
$StopSearchLabels = @('Stop Targeting', 'Stop Exploring', 'Zatrzymaj celowanie', 'Zatrzymaj eksplorację', 'Suche stoppen', 'Arrêter', 'Detener', 'Parar', '停止', '중지')
$ConfirmHeadingLabels = @('Redraw Confirmation', 'Potwierdzenie przelosowania', 'Neuzeichnen bestätigen', 'Confirmation de retirage', 'Confirmación de redibujo', 'Confirmação de redesenho', '再描画の確認', '리드로우 확인', '重绘确认')
$ConfirmButtonLabels = @('Redraw', 'Przelosuj', 'Neuzeichnen', 'Redessiner', 'Redibujar', 'Redesenhar', '再描画', '리드로우', '重绘')
$CancelButtonLabels = @('Cancel', 'Anuluj', 'Abbrechen', 'Annuler', 'Cancelar', 'キャンセル', '취소', '取消')
$AuditThresholdLabels = @('Audit Threshold', 'Próg audytu', 'Audit-Grenze', "Seuil d'audit", 'Umbral de auditoría',
    'Limite de Auditoria', '監査しきい値', '심사 임계치', '审核阈值', 'Soglia Audit', 'Drempel audit',
    'Pragul de audit', 'Порог Аудита', 'Denetim Eşiği', 'حد مراجعة الحسابات')
$ShowAuditSliderMessage = 'Show the Audit Threshold slider under Portfolio Review in the game.'

$TargetedLabelSet = New-LabelSet $TargetedButtonLabels
$RedrawWorldLabelSet = New-LabelSet $RedrawWorldLabels
$StopSearchLabelSet = New-LabelSet $StopSearchLabels
$CancelLabelSet = New-LabelSet $CancelButtonLabels
$AuditThresholdLabelSet = New-LabelSet $AuditThresholdLabels

# Rarity slider labels by rarity. Add a language's names here to verify its slider order too;
# labels the table does not know are still checked for position, count and repeats.
$RarityLabels = [ordered]@{
    SCRAP = @('SCRAP')
    ROUGH = @('ROUGH')
    FRAMED = @('FRAMED')
    OPUS = @('OPUS')
    MASTERPIECE = @('MASTERPIECE')
}

function Get-RarityForLabel([string] $Name) {
    foreach ($rarity in $RarityLabels.Keys) {
        if ($RarityLabels[$rarity] -contains $Name) { return $rarity }
    }
    return $null
}

function Find-ElementsByAnyName($Root, [string[]] $Names, $ControlType, [switch] $IncludeOffscreen) {
    $condition = New-NameOrCondition $Names $ControlType
    foreach ($element in $Root.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($IncludeOffscreen -or !$element.Current.IsOffscreen) { $element }
    }
}

function Get-VisibleButtons($Window) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    $visible = [System.Collections.Generic.List[object]]::new()
    foreach ($button in $Window.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)) {
        if (!$button.Current.IsOffscreen) { $visible.Add($button) }
    }
    return ,$visible
}

function Find-VisibleButtons($Root, [string[]] $Names) {
    Find-ElementsByAnyName $Root $Names ([Windows.Automation.ControlType]::Button)
}

function Get-ProcessExe($Process) {
    if ($Process.Path) { return $Process.Path }
    if (!('RedrawProcessImage' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class RedrawProcessImage {
    [DllImport("kernel32.dll")]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref int length);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    public static string Read(int processId) {
        const uint queryLimitedInformation = 0x1000;
        var process = OpenProcess(queryLimitedInformation, false, processId);
        if (process == IntPtr.Zero) return null;
        try {
            var image = new StringBuilder(32768);
            int length = image.Capacity;
            return QueryFullProcessImageName(process, 0, image, ref length) ? image.ToString() : null;
        } finally {
            CloseHandle(process);
        }
    }
}
'@
    }
    return [RedrawProcessImage]::Read($Process.Id)
}

function Get-GameWindow([int] $ReqExpectedPid) {
    $windows = @(Get-Process -Name $ScriptProcessName -ErrorAction SilentlyContinue | Where-Object {
        $_.MainWindowHandle -ne [IntPtr]::Zero -and (Get-ProcessExe $_) -eq $ScriptInstalledExe
    })
    if ($windows.Count -ne 1) {
        throw 'Open a single Rejected Draft window from the current Steam installation.'
    }
    $game = $windows[0]
    if ($ReqExpectedPid -gt 0 -and $game.Id -ne $ReqExpectedPid) {
        throw 'The Rejected Draft process changed. Restart the redraw session.'
    }
    $window = [Windows.Automation.AutomationElement]::FromHandle($game.MainWindowHandle)
    if ($window.Current.ProcessId -ne $game.Id) {
        throw 'The Rejected Draft window changed. Restart the redraw session.'
    }
    return @{ Window = $window; ProcessId = $game.Id }
}

# One pass over the sliders instead of one tree search per localized label.
function Get-AuditSlider($Window, [switch] $AllowMissing) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Slider)
    $sliders = @($Window.FindAll([Windows.Automation.TreeScope]::Descendants, $condition) |
        Where-Object { !$_.Current.IsOffscreen -and $AuditThresholdLabelSet.Contains("$($_.Current.Name)") })
    if ($sliders.Count -ne 1 -or !$sliders[0].Current.IsEnabled) {
        if ($AllowMissing -and $sliders.Count -le 1) { return $null }
        throw $ShowAuditSliderMessage
    }
    $pattern = $sliders[0].GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
    if ($pattern.Current.IsReadOnly -or $pattern.Current.Minimum -ne 5 -or $pattern.Current.Maximum -lt 5) {
        throw 'Unexpected Audit Threshold slider range.'
    }
    return $pattern
}

function Parse-RedrawSummaryButtons($Buttons, [switch] $AllowUnverified) {
    if (!$Buttons.Count) { return }
    if ($Buttons.Count -ne 1) {
        if ($AllowUnverified) { return @{ Pending = $true } }
        throw 'More than one Redraw Summary is open.'
    }
    $button = $Buttons[0]
    $number = $Walker.GetPreviousSibling($button)
    $hashMark = if ($null -ne $number) { $Walker.GetPreviousSibling($number) }
    $summary = 0
    if (!$button.Current.IsEnabled -or $null -eq $hashMark -or $hashMark.Current.Name.Trim() -ne '#' -or
        $number.Current.ControlType -ne [Windows.Automation.ControlType]::Text -or
        ![int]::TryParse($number.Current.Name.Trim(), [ref] $summary) -or $summary -lt 1) {
        if ($AllowUnverified) { return @{ Pending = $true } }
        throw 'The open Redraw Summary has no verified redraw number.'
    }
    return @{ Button = $button; Number = $summary }
}

function Get-RedrawSummary($Window, [switch] $AllowUnverified, $VisibleButtons = $null) {
    $buttons = if ($null -ne $VisibleButtons) {
        @($VisibleButtons | Where-Object { $_.Current.AutomationId -eq 'close-redraw-summary-btn' })
    } else {
        @(Find-Elements $Window ([Windows.Automation.AutomationElement]::AutomationIdProperty) `
            'close-redraw-summary-btn' ([Windows.Automation.ControlType]::Button))
    }
    return Parse-RedrawSummaryButtons $buttons -AllowUnverified:$AllowUnverified
}

function Get-NativeMinimums($Target) {
    # Chromium flattens the Redraw panel. Each rarity appears as text, slider, spinner.
    $panel = $Walker.GetParent($Target)
    $spinners = @(
        for ($child = $Walker.GetFirstChild($panel); $null -ne $child; $child = $Walker.GetNextSibling($child)) {
            if ($child.Equals($Target)) { break }
            if ($child.Current.ControlType -eq [Windows.Automation.ControlType]::Spinner) { $child }
        }
    )
    $rarities = @('SCRAP', 'ROUGH', 'FRAMED', 'OPUS', 'MASTERPIECE')
    if ($spinners.Count -lt 4 -or $spinners.Count -gt $rarities.Count) {
        throw 'The Steam game does not expose the expected rarity controls.'
    }
    $offset = $rarities.Count - $spinners.Count
    $values = [int[]]::new($rarities.Count)
    $labels = @()
    $knownCount = 0
    for ($index = 0; $index -lt $spinners.Count; $index++) {
        $spinner = $spinners[$index]
        $slider = $Walker.GetPreviousSibling($spinner)
        $label = if ($null -ne $slider) { $Walker.GetPreviousSibling($slider) }
        $rarity = $rarities[$index + $offset]
        $name = if ($null -ne $label) { "$($label.Current.Name)".Trim() } else { '' }
        $knownRarity = Get-RarityForLabel $name
        if ($null -ne $knownRarity) { $knownCount++ }
        # A recognized label must name the rarity in its position, and no label may repeat.
        if ($null -eq $label -or $label.Current.ControlType -ne [Windows.Automation.ControlType]::Text -or
            $slider.Current.ControlType -ne [Windows.Automation.ControlType]::Slider -or
            [string]::IsNullOrWhiteSpace($name) -or
            ($null -ne $knownRarity -and $knownRarity -ne $rarity) -or
            ($name -ne '???' -and $labels -contains $name)) {
            throw 'The Steam game does not expose its rarity controls in the expected order.'
        }
        $labels += $name
        $pattern = $null
        if (!$spinner.TryGetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern, [ref] $pattern)) {
            throw "Could not read the $rarity minimum from Rejected Draft."
        }
        $value = $pattern.Current.Value
        if ([double]::IsNaN($value) -or $value -lt 0 -or $value -gt [int]::MaxValue -or
            $value -ne [Math]::Truncate($value) -or ($label.Current.Name -eq '???' -and $value -ne 0)) {
            throw "Rejected Draft returned an unexpected $rarity minimum."
        }
        $values[$index + $offset] = [int] $value
    }
    # In a language whose rarity names are known, every label must be one of them or '???'.
    $locked = @($labels | Where-Object { $_ -eq '???' }).Count
    if ($knownCount -gt 0 -and $knownCount + $locked -ne $spinners.Count) {
        throw 'The Steam game does not expose its rarity controls in the expected order.'
    }
    return ($values -join ',')
}

function Get-TargetedControl($Window, [string] $ReqMinimums, [string] $TargetButtonName, $VisibleButtons = $null) {
    if ($null -eq $VisibleButtons) { $VisibleButtons = Get-VisibleButtons $Window }
    if ($TargetButtonName -eq 'Redraw World') {
        $expectedSet = $RedrawWorldLabelSet
        $alternativeSet = $TargetedLabelSet
    } else {
        $expectedSet = $TargetedLabelSet
        $alternativeSet = $RedrawWorldLabelSet
    }
    $buttons = [System.Collections.Generic.List[object]]::new()
    $alternative = [System.Collections.Generic.List[object]]::new()
    foreach ($btn in $VisibleButtons) {
        $btnName = "$($btn.Current.Name)"
        if ($StopSearchLabelSet.Contains($btnName)) {
            return @{ Message = 'Rejected Draft is still searching for a board.' }
        }
        if ($expectedSet.Contains($btnName)) { $buttons.Add($btn) }
        elseif ($alternativeSet.Contains($btnName)) { $alternative.Add($btn) }
    }
    if (!$buttons.Count) {
        $alternativeName = if ($TargetButtonName -eq 'Targeted Redraw') { 'Redraw World' } else { 'Targeted Redraw' }
        if ($alternative.Count -eq 1) {
            $actual = Get-NativeMinimums $alternative[0]
            throw "Rejected Draft shows $alternativeName with rarity minimums $actual. Expected $TargetButtonName with $ReqMinimums."
        }
        return @{ Message = 'Open Archive > Redraw in Rejected Draft and select the configured rarity search.' }
    }
    if ($buttons.Count -ne 1) { throw "Rejected Draft exposed more than one $TargetButtonName button." }
    $button = $buttons[0]
    $actual = Get-NativeMinimums $button
    if ($actual -ne $ReqMinimums) {
        throw "The Steam rarity minimums changed. Expected $ReqMinimums, found $actual."
    }
    if (!$button.Current.IsEnabled) {
        return @{ Message = "$TargetButtonName is currently disabled in Rejected Draft." }
    }
    return @{ Button = $button }
}

function Find-ConfirmationHeading($Window) {
    foreach ($element in $Window.FindAll([Windows.Automation.TreeScope]::Descendants, $ScriptConfirmHeadingCondition)) {
        if (!$element.Current.IsOffscreen) { $element }
    }
}

function Get-ConfirmationButton($Heading) {
    # Restrict the action to the game overlay dialog containing the verified heading.
    for ($group = $Walker.GetParent($Heading); $null -ne $group; $group = $Walker.GetParent($group)) {
        if ($group.Current.ControlType -eq [Windows.Automation.ControlType]::Document) { break }
        $classes = $group.Current.ClassName -split '\s+'
        $isOverlay = ('fixed' -in $classes -and 'inset-0' -in $classes) -or
            $group.Current.ControlType -eq [Windows.Automation.ControlType]::Window -or
            $group.Current.LocalizedControlType -eq 'dialog'
        if ($isOverlay) {
            $buttons = @(Find-ElementsByAnyName $group $ConfirmButtonLabels ([Windows.Automation.ControlType]::Button) -IncludeOffscreen)
            if ($buttons.Count -eq 1) {
                $cancel = $Walker.GetPreviousSibling($buttons[0])
                if ($null -ne $cancel -and $cancel.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and
                    $CancelLabelSet.Contains($cancel.Current.Name.Trim()) -and $cancel.Current.IsEnabled) {
                    return $buttons[0]
                }
            }
            if ('fixed' -in $classes -and 'inset-0' -in $classes) { break }
        }
    }
    throw 'The Redraw Confirmation opened without a verified Redraw and Cancel button pair.'
}

function Invoke-VerifiedButton($Button) {
    $pattern = $null
    if ($Button.Current.IsOffscreen -or !$Button.Current.IsEnabled -or
        !$Button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref] $pattern)) {
        throw 'The verified Rejected Draft button is unavailable.'
    }
    $pattern.Invoke()
}

function Invoke-ConfirmationButton($Button) {
    if ($Button.Current.IsOffscreen) {
        $scroll = $null
        if (!$Button.TryGetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern, [ref] $scroll)) {
            throw 'Rejected Draft cannot scroll its verified Redraw button into view.'
        }
        $scroll.ScrollIntoView()
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while ($Button.Current.IsOffscreen -and $wait.ElapsedMilliseconds -lt 1000) {
            Start-Sleep -Milliseconds 40
        }
    }
    Invoke-VerifiedButton $Button
}

function Invoke-RedrawCommand(
    [string] $ReqAction,
    [string] $ReqMinimums,
    [int] $ReqExpectedPid = 0,
    [int] $ReqExpectedSummary = 0,
    [int] $ReqSkipConfirm = 0,
    [int] $ReqExpectedAudit = 0,
    [int] $ReqNewAudit = 0,
    [int] $ReqAuditMax = 0
) {
    if ($ReqAction -notin @('Inspect', 'Advance', 'InspectAudit', 'SetAudit')) {
        throw "Unsupported redraw action: $ReqAction."
    }
    if ($ReqMinimums -notmatch '^\d+(,\d+){4}$') {
        throw "Invalid rarity minimums: $ReqMinimums."
    }
    $normalizedMinimums = (($ReqMinimums -split ',') | ForEach-Object { [int] $_ }) -join ','
    $targetButtonName = if ($normalizedMinimums -eq '0,0,0,0,0') { 'Redraw World' } else { 'Targeted Redraw' }
    if ($ReqAction -eq 'Advance' -and ($ReqExpectedPid -lt 1 -or $ReqExpectedSummary -lt 1)) {
        throw 'Advance requires the verified Rejected Draft process and summary number.'
    }
    $game = Get-GameWindow $ReqExpectedPid
    if ($ReqAction -in @('InspectAudit', 'SetAudit')) {
        $visibleButtons = Get-VisibleButtons $game.Window
        $stopFound = $false
        foreach ($btn in $visibleButtons) {
            if ($StopSearchLabelSet.Contains("$($btn.Current.Name)")) { $stopFound = $true; break }
        }
        if ($stopFound -or @(Find-ConfirmationHeading $game.Window).Count) {
            throw 'Finish the native redraw before changing Audit Threshold.'
        }
        $slider = Get-AuditSlider $game.Window -AllowMissing:($ReqAction -eq 'InspectAudit')
        if ($null -eq $slider) {
            return @{ ready = $false; pid = $game.ProcessId; message = $ShowAuditSliderMessage }
        }
        if ($ReqAction -eq 'SetAudit') {
            if ($ReqExpectedPid -lt 1 -or $ReqExpectedAudit -ne $slider.Current.Value -or $slider.Current.Maximum -ne $ReqAuditMax `
                -or $ReqNewAudit -lt 5 -or $ReqNewAudit -gt $ReqAuditMax -or $ReqNewAudit % 5 -ne 0) {
                throw 'Audit Threshold changed or the new value is outside the verified range.'
            }
            $slider.SetValue($ReqNewAudit)
            Start-Sleep -Milliseconds 250
            $slider = Get-AuditSlider $game.Window
            if ($slider.Current.Value -ne $ReqNewAudit) { throw 'The game did not apply Audit Threshold.' }
        }
        return @{ ready = $true; pid = $game.ProcessId; threshold = $slider.Current.Value; max = $slider.Current.Maximum }
    }

    $openSummaryMessage = 'Open Archive > Redraw and View Last Redraw Summary in Rejected Draft.'
    $visibleButtons = Get-VisibleButtons $game.Window
    $target = Get-TargetedControl $game.Window $normalizedMinimums $targetButtonName $visibleButtons

    if ($ReqAction -eq 'Inspect') {
        $status = @{ ready = $false; pid = $game.ProcessId }
        if (@(Find-ConfirmationHeading $game.Window).Count) {
            $status.message = 'Close the existing Redraw Confirmation in Rejected Draft.'
        } elseif ($null -eq $target.Button) {
            $status.message = $target.Message
        } else {
            $summary = Get-RedrawSummary $game.Window -AllowUnverified -VisibleButtons $visibleButtons
            if ($null -eq $summary) {
                $status.message = $openSummaryMessage
            } elseif ($summary.Pending) {
                $status.message = 'Waiting for the completed redraw summary in the game.'
                $status.pending = $true
            } else {
                $status.summary = $summary.Number
                $status.ready = $true
            }
        }
        return $status
    }

    $summary = Get-RedrawSummary $game.Window -VisibleButtons $visibleButtons

    if (@(Find-ConfirmationHeading $game.Window).Count) {
        throw 'Close the existing Redraw Confirmation in Rejected Draft.'
    }
    if ($null -eq $target.Button) { throw $target.Message }
    if ($null -eq $summary -or $summary.Number -ne $ReqExpectedSummary) {
        throw 'The Rejected Draft summary changed. Restart the redraw session from the verified board.'
    }

    Invoke-VerifiedButton $summary.Button
    $wait = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 40
        $summary = Get-RedrawSummary $game.Window -AllowUnverified
    } while ($null -ne $summary -and $wait.ElapsedMilliseconds -lt 1500)
    if ($null -ne $summary) { throw 'Rejected Draft did not close the verified Redraw Summary.' }
    if (@(Find-ConfirmationHeading $game.Window).Count) {
        throw 'An unexpected Redraw Confirmation opened before starting the targeted redraw.'
    }
    $target = Get-TargetedControl $game.Window $normalizedMinimums $targetButtonName
    if ($null -eq $target.Button) { throw $target.Message }
    Invoke-VerifiedButton $target.Button

    $wait.Restart()
    # A confirmation that opens despite Skip Redraw Confirmation must be caught here, not left open.
    $confirmTimeoutMs = if ($ReqSkipConfirm) { 400 } else { 2000 }
    do {
        Start-Sleep -Milliseconds 40
        $headings = @(Find-ConfirmationHeading $game.Window)
    } while ($headings.Count -eq 0 -and $wait.ElapsedMilliseconds -lt $confirmTimeoutMs)
    if ($ReqSkipConfirm -and $headings.Count) {
        throw 'Rejected Draft opened a confirmation despite Skip Redraw Confirmation being enabled in the save.'
    }
    if (!$ReqSkipConfirm) {
        if ($headings.Count -ne 1) { throw 'Rejected Draft did not open a single expected Redraw Confirmation.' }
        Invoke-ConfirmationButton (Get-ConfirmationButton $headings[0])
    }
    return @{ sent = $true }
}

try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $Walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    $ScriptInstalledExe = [IO.Path]::GetFullPath($ExpectedExe)
    $ScriptProcessName = [IO.Path]::GetFileNameWithoutExtension($ScriptInstalledExe)
    $ScriptConfirmHeadingCondition = New-NameOrCondition $ConfirmHeadingLabels $null

    if ($Persistent) {
        [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        while ($null -ne ($line = [Console]::In.ReadLine())) {
            # A .NET Framework parent on a UTF-8 console starts its input with a byte order mark.
            $line = $line.TrimStart([char] 0xFEFF)
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            try {
                $req = $line | ConvertFrom-Json
                $res = Invoke-RedrawCommand `
                    -ReqAction "$($req.action)" `
                    -ReqMinimums "$($req.minimums)" `
                    -ReqExpectedPid ([int] $req.expectedPid) `
                    -ReqExpectedSummary ([int] $req.expectedSummary) `
                    -ReqSkipConfirm ([int] $req.skipConfirm) `
                    -ReqExpectedAudit ([int] $req.expectedAudit) `
                    -ReqNewAudit ([int] $req.newAudit) `
                    -ReqAuditMax ([int] $req.auditMax)
                [Console]::Out.WriteLine((@{ ok = $true; result = $res } | ConvertTo-Json -Compress -Depth 5))
            } catch {
                [Console]::Out.WriteLine((@{ ok = $false; error = "$($_.Exception.Message)" } | ConvertTo-Json -Compress))
            }
            [Console]::Out.Flush()
        }
        exit 0
    }

    $result = Invoke-RedrawCommand `
        -ReqAction $Action `
        -ReqMinimums $Minimums `
        -ReqExpectedPid $ExpectedPid `
        -ReqExpectedSummary $ExpectedSummary `
        -ReqSkipConfirm $SkipConfirm `
        -ReqExpectedAudit $ExpectedAudit `
        -ReqNewAudit $NewAudit `
        -ReqAuditMax $AuditMax
    $result | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
