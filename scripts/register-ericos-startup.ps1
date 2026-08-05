$ErrorActionPreference = "Stop"

$ProjectRoot = (
    Resolve-Path (
        Join-Path $PSScriptRoot ".."
    )
).Path

$LauncherPath = Join-Path `
    $PSScriptRoot `
    "start-ericos.ps1"

$PowerShellPath = Join-Path `
    $env:SystemRoot `
    "System32\WindowsPowerShell\v1.0\powershell.exe"

$UserId = (
    "$env:USERDOMAIN\$env:USERNAME"
)

$Arguments = (
    "-NoProfile " +
    "-ExecutionPolicy Bypass " +
    "-WindowStyle Hidden " +
    "-File `"$LauncherPath`" " +
    "-Watch"
)

$Action = New-ScheduledTaskAction `
    -Execute $PowerShellPath `
    -Argument $Arguments `
    -WorkingDirectory $ProjectRoot

$Trigger = New-ScheduledTaskTrigger `
    -AtLogOn `
    -User $UserId

$Principal = New-ScheduledTaskPrincipal `
    -UserId $UserId `
    -LogonType Interactive `
    -RunLevel Limited

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 `
    -RestartInterval (
        New-TimeSpan `
            -Minutes 1
    )

Register-ScheduledTask `
    -TaskName "EricOS Voice" `
    -Action $Action `
    -Trigger $Trigger `
    -Principal $Principal `
    -Settings $Settings `
    -Description (
        "Starts and monitors EricOS " +
        "after Eric logs into Windows."
    ) `
    -Force

Write-Host (
    "EricOS Voice startup task registered."
)