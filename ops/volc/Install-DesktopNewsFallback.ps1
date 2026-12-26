# Run once as the interactive user who already has the stock-production-admin SSH alias.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Pythonw)

$ErrorActionPreference = 'Stop'
$Pythonw = (Resolve-Path -LiteralPath $Pythonw).Path
if ((Split-Path -Leaf $Pythonw) -ne 'pythonw.exe') { throw 'Select pythonw.exe' }
$task = 'StockNewsFallback'
$dest = Join-Path $env:LOCALAPPDATA $task
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    throw 'StockNewsFallback already exists. Review the current installation before replacing it.'
}
if (Test-Path -LiteralPath $dest) { throw 'Target directory already exists.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$files = @(
    (Join-Path $PSScriptRoot 'news_desktop_fallback.py')
    (Join-Path $root '.github/scripts/bloomberg_relay.py')
    (Join-Path $root '.github/scripts/sina_relay.py')
)
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $account)
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(3) -RepetitionInterval (New-TimeSpan -Minutes 3))
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 4)
$action = New-ScheduledTaskAction -Execute $Pythonw -WorkingDirectory $dest -Argument ('-I -B "' + (Join-Path $dest 'news_desktop_fallback.py') + '"')
New-Item -Path $dest -ItemType Directory | Out-Null
foreach ($file in $files) {
    Copy-Item -LiteralPath $file -Destination $dest
    $copied = Join-Path $dest (Split-Path -Leaf $file)
    if ((Get-FileHash -LiteralPath $file).Hash -ne (Get-FileHash -LiteralPath $copied).Hash) {
        throw 'Installed file verification failed.'
    }
}
Register-ScheduledTask -TaskName $task -Principal $principal -Action $action -Trigger $triggers -Settings $settings -Description 'Refresh stale public Sina and Bloomberg feeds using the existing restricted receiver. No stored credentials.' | Out-Null
Start-ScheduledTask -TaskName $task
