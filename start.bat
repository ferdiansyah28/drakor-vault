@echo off
chcp 65001 >nul
cd /d "%~dp0"
title DrakorVault - K-Drama & Film Archive

set "PYEXE="
if exist "%LOCALAPPDATA%\Programs\Python\Python314\python.exe" (
    set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python314\python.exe"
) else (
    where python >nul 2>nul && set "PYEXE=python"
)
if "%PYEXE%"=="" (
    where py >nul 2>nul && set "PYEXE=py"
)
if "%PYEXE%"=="" (
    echo [ERROR] Python tidak ditemukan. Pastikan Python 3.10+ sudah terpasang.
    pause
    exit /b 1
)

echo.
echo   ==========================================
echo     DrakorVault - AsianWiki Live Connector
echo   ==========================================
echo.
echo   Membuka http://127.0.0.1:8765 ...
echo   Jangan tutup jendela ini selama memakai website.
echo.

start "" "http://127.0.0.1:8765"
"%PYEXE%" server.py --port 8765
pause
