# Registers the "poly-tracker pm2" task: pm2-resurrect.cmd one minute after
# Windows starts, as this account, whether or not anyone logs on (S4U: no
# password stored; local files and the internet work, Windows file shares do not).
# Run once from an elevated PowerShell (Run as administrator):
#   powershell -ExecutionPolicy Bypass -File D:\RJH\run\poly-tracker\pm2-boot-task.ps1
$ErrorActionPreference = 'Stop'
# pm2 runs as RJH (C:\Users\RJH\.pm2): elevate as RJH, not as another admin such as root.
if ($env:USERNAME -ne 'RJH') { throw "run this as RJH (Run as administrator from RJH's session), not $env:USERNAME" }
$cmd = Join-Path $PSScriptRoot 'pm2-resurrect.cmd'
$user = "$env:USERDOMAIN\$env:USERNAME"

$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT1M' # the network first
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`""
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

Register-ScheduledTask -TaskName 'poly-tracker pm2' -Description 'pm2 resurrect after a reboot (poly-bot, poly-dashboard, poly-review, poly-backup)' `
  -Trigger $trigger -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Get-ScheduledTask -TaskName 'poly-tracker pm2' | Select-Object TaskName, State, @{n = 'runs as'; e = { $_.Principal.UserId } }

# The logon entry pm2-windows-startup left (HKCU Run "PM2") runs `pm2 resurrect`
# through a global pm2 this account does not have; point it at the same script.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$vbs = Join-Path $env:APPDATA 'npm\node_modules\pm2-windows-startup\invisible.vbs'
if (Test-Path $vbs) {
  Set-ItemProperty -Path $run -Name PM2 -Value "wscript.exe `"$vbs`" `"$cmd`""
  "logon entry PM2: $((Get-ItemProperty $run).PM2)"
}
