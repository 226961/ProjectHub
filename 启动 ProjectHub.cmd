@echo off
setlocal
set "PROJECTHUB_EXE=%~dp0release\tauri-v1.0.0-ui7\ProjectHubTauri.exe"
if not exist "%PROJECTHUB_EXE%" (
  echo ERROR: The official Tauri package is missing.
  echo Expected: "%PROJECTHUB_EXE%"
  echo No historical or development version will be launched.
  exit /b 1
)
start "" "%PROJECTHUB_EXE%" --projecthub-root "%~dp0." --profile live
if errorlevel 1 exit /b 1
exit /b 0
