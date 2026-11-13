@echo off
setlocal
cd /d "%~dp0"
where py.exe >nul 2>&1
if errorlevel 1 (
    python.exe launcher.py %*
) else (
    py.exe -3 launcher.py %*
)
if errorlevel 1 (
    echo Job Apply could not finish. Check the message above and data\logs.
    pause
    exit /b 1
)
