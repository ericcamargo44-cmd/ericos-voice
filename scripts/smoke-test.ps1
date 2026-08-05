$ErrorActionPreference = "Stop"

$BaseUrl = "http://localhost:3001"

Write-Host "Testing EricOS server..."

$health = Invoke-RestMethod `
  "$BaseUrl/health"

$wake = Invoke-RestMethod `
  "$BaseUrl/api/wake/status"

$guard = Invoke-RestMethod `
  "$BaseUrl/api/realtime/guard"

if (-not $wake.configured) {
    throw (
        "Wake listener is not configured."
    )
}

if (
    $guard.remainingMonthlySeconds `
      -le 0
) {
    throw (
        "Realtime monthly allowance is exhausted."
    )
}

Write-Host ""
Write-Host "Health:"
$health | Format-List

Write-Host "Wake listener:"
$wake | Format-List

Write-Host "Realtime guard:"
$guard | Format-List

Write-Host ""
Write-Host "EricOS smoke test passed."