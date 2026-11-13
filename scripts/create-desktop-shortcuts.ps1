$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launcher = Join-Path $PSScriptRoot 'launch-local.ps1'
foreach ($item in @(
    @{ Name = 'PET 口语练习'; Arguments = '' },
    @{ Name = '停止 PET 口语练习'; Arguments = ' -Stop' }
)) {
    $path = Join-Path $desktop ($item.Name + '.lnk')
    if (Test-Path -LiteralPath $path) {
        $existing = $shell.CreateShortcut($path)
        if ($existing.Arguments -notlike ('*' + $launcher + '*')) {
            throw ('A different shortcut already exists: ' + $path)
        }
    }
    $shortcut = $shell.CreateShortcut($path)
    $shortcut.TargetPath = $powerShell
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $launcher + '"' + $item.Arguments
    $shortcut.WorkingDirectory = $projectRoot
    $shortcut.Description = $item.Name
    $shortcut.Save()
    Write-Output $path
}
