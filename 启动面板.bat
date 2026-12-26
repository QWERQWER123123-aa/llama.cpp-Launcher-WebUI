@echo off
setlocal
chcp 65001 >nul
title LlamaDeck - llama.cpp Server
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    python -m venv .venv
    if errorlevel 1 goto fail
)
".venv\Scripts\python.exe" -c "import aiohttp, psutil, pynvml" 2>nul
if errorlevel 1 (
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 goto fail
)
".venv\Scripts\python.exe" -X utf8 launcher.py %*
if errorlevel 1 goto fail
exit /b
:fail
pause
exit /b 1
