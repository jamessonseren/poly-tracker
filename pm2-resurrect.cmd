@echo off
rem Starts pm2 and the apps saved in its dump (pm2 save) after a reboot.
rem Run at Windows startup by the "poly-tracker pm2" task (pm2-boot-task.ps1)
rem and again at logon by the HKCU Run key "PM2". Safe to run twice: resurrect
rem starts only apps that are not running, and a second poly-bot refuses to
rem start while the first one's heartbeat is fresh (assertSoleInstance).
rem Why: on 2026-11-05 the machine rebooted at 09:20 UTC and nothing ran until
rem a logon at 11:36 - the Run key alone waits for a logon, and called a global
rem pm2 this account does not have.
set "PM2_HOME=%USERPROFILE%\.pm2"
cd /d "%~dp0"
echo %DATE% %TIME% resurrect (%USERNAME%) >> "%~dp0apps\bot\logs\pm2-boot.log"
"C:\Program Files\nodejs\node.exe" "%~dp0node_modules\pm2\bin\pm2" resurrect >> "%~dp0apps\bot\logs\pm2-boot.log" 2>&1
