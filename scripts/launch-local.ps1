param([switch]$Stop)
$ErrorActionPreference = 'Stop'
try {
    $projectRoot = Split-Path -Parent $PSScriptRoot
    Set-Location -LiteralPath $projectRoot
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCommand) { $nodeCommand.Source } else { $null }
    if (-not $nodePath) {
        foreach ($candidate in @(
            "$env:LOCALAPPDATA\mise\shims\node.exe",
            "$env:USERPROFILE\scoop\shims\node.exe",
            "$env:ProgramFiles\nodejs\node.exe"
        )) {
            if (Test-Path -LiteralPath $candidate) { $nodePath = $candidate; break }
        }
    }
    if (-not $nodePath) { throw 'Please install Node.js 24 or newer, then try again: https://nodejs.org/' }
    $arguments = @((Join-Path $PSScriptRoot 'launch-local.mjs'))
    if ($Stop) { $arguments += '--stop' }
    & $nodePath @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Startup failed. See the message above and .local\launcher.log.' }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'PET', 'OK', 'Error') | Out-Null
    exit 1
}
