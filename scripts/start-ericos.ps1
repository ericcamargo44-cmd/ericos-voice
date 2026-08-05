param(
    [switch]$NoBrowser,
    [switch]$Watch
)

$ErrorActionPreference = "Stop"

$ProjectRoot = (
    Resolve-Path (
        Join-Path $PSScriptRoot ".."
    )
).Path

$RuntimeDirectory = Join-Path `
    $ProjectRoot `
    ".runtime"

$LogDirectory = Join-Path `
    $RuntimeDirectory `
    "logs"

$PidFile = Join-Path `
    $RuntimeDirectory `
    "ericos.pid"

New-Item `
    -ItemType Directory `
    -Force `
    $LogDirectory |
    Out-Null

function Test-Endpoint {
    param(
        [Parameter(Mandatory)]
        [string]$Uri
    )

    try {
        $response = Invoke-WebRequest `
            -Uri $Uri `
            -UseBasicParsing `
            -TimeoutSec 2

        return (
            $response.StatusCode -ge 200 -and
            $response.StatusCode -lt 500
        )
    }
    catch {
        return $false
    }
}

function Test-EricOSReady {
    $serverReady = Test-Endpoint `
        -Uri "http://localhost:3001/health"

    $clientReady = Test-Endpoint `
        -Uri "http://localhost:5173"

    return (
        $serverReady -and
        $clientReady
    )
}

function Wait-ForEricOS {
    param(
        [int]$TimeoutSeconds = 45
    )

    $deadline = (
        Get-Date
    ).AddSeconds(
        $TimeoutSeconds
    )

    while (
        (Get-Date) -lt $deadline
    ) {
        if (Test-EricOSReady) {
            return $true
        }

        Start-Sleep `
            -Milliseconds 750
    }

    return $false
}

function Stop-RecordedProcess {
    if (
        -not (
            Test-Path $PidFile
        )
    ) {
        return
    }

    $recordedPid = Get-Content `
        $PidFile `
        -ErrorAction SilentlyContinue

    if (
        $recordedPid -match "^\d+$"
    ) {
        & taskkill.exe `
            /PID $recordedPid `
            /T `
            /F `
            2>$null |
            Out-Null
    }

    Remove-Item `
        $PidFile `
        -Force `
        -ErrorAction SilentlyContinue
}

function Start-EricOSProcess {
    $npmPath = (
        Get-Command `
            npm.cmd `
            -ErrorAction Stop
    ).Source

    $timestamp = Get-Date `
        -Format "yyyyMMdd-HHmmss"

    $outputLog = Join-Path `
        $LogDirectory `
        "ericos-$timestamp.out.log"

    $errorLog = Join-Path `
        $LogDirectory `
        "ericos-$timestamp.error.log"

    $process = Start-Process `
        -FilePath $npmPath `
        -ArgumentList @(
            "run",
            "dev"
        ) `
        -WorkingDirectory $ProjectRoot `
        -WindowStyle Minimized `
        -RedirectStandardOutput $outputLog `
        -RedirectStandardError $errorLog `
        -PassThru

    Set-Content `
        -Path $PidFile `
        -Value $process.Id

    return $process
}

$ericosProcess = $null

if (-not (Test-EricOSReady)) {
    $ericosProcess = Start-EricOSProcess
}

if (-not (Wait-ForEricOS)) {
    throw (
        "EricOS did not become ready. " +
        "Check .runtime/logs."
    )
}

if (-not $NoBrowser) {
    Start-Process `
        "http://localhost:5173/?startup=1"
}

if (-not $Watch) {
    exit 0
}

$consecutiveFailures = 0

while ($true) {
    Start-Sleep `
        -Seconds 15

    if (Test-EricOSReady) {
        $consecutiveFailures = 0
        continue
    }

    $consecutiveFailures += 1

    if (
        $consecutiveFailures -lt 3
    ) {
        continue
    }

    Stop-RecordedProcess

    $ericosProcess = (
        Start-EricOSProcess
    )

    if (Wait-ForEricOS) {
        $consecutiveFailures = 0
    }
    else {
        Start-Sleep `
            -Seconds 15
    }
}