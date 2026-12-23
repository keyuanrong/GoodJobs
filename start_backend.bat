@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
    py -3 launch.py
) else (
    python launch.py
)
if errorlevel 1 (
    echo GoodJobs could not start. Check Python 3.10+ and your network connection.
    pause
)
