@echo off
cd /d "%~dp0"
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start http://localhost:8765"
python -m http.server 8765
