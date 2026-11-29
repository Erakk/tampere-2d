@echo off
rem Starts the local map server and opens the demo in your browser.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
node tools\serve.mjs 5173 --open
pause
