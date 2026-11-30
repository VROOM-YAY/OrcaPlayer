@echo off
setlocal
title OrcaPlayer - package
cd /d "%~dp0"

echo.
echo === OrcaPlayer: updating and packaging ===
echo.

where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js / npm was not found. Install Node.js from https://nodejs.org and run this again.
  goto :fail
)

echo [1/3] Installing / updating dependencies...
call npm install
if errorlevel 1 goto :fail

echo.
echo [2/3] Cleaning old build output...
if exist "dist\win-unpacked" rmdir /s /q "dist\win-unpacked"
del /q "dist\*.exe" "dist\*.blockmap" "dist\*.yml" 2>nul

echo.
echo [3/3] Building native host and installer...
call npm run dist
if errorlevel 1 goto :fail

echo.
echo === Done ===
echo Installer: "%~dp0dist\OrcaPlayer Setup.exe"
echo.
pause
exit /b 0

:fail
echo.
echo *** Packaging FAILED - see the messages above. ***
echo.
pause
exit /b 1
