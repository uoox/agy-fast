@echo off
setlocal
if /I "%AGY_FAST_RTK_ALLOW_MODE%"=="off" (
  echo {}
  exit /b 0
)
set "RTK_BIN=%AGY_FAST_RTK_BIN%"
if /I "%RTK_BIN%"=="none" set "RTK_BIN="
if /I "%RTK_BIN%"=="off" set "RTK_BIN="
if "%RTK_BIN%"=="" (
  for %%I in (rtk.exe) do set "RTK_BIN=%%~$PATH:I"
)
if "%RTK_BIN%"=="" if exist "%USERPROFILE%\.cargo\bin\rtk.exe" set "RTK_BIN=%USERPROFILE%\.cargo\bin\rtk.exe"
if "%RTK_BIN%"=="" if exist "%LOCALAPPDATA%\rtk\rtk.exe" set "RTK_BIN=%LOCALAPPDATA%\rtk\rtk.exe"
if not "%RTK_BIN%"=="" if exist "%RTK_BIN%" (
  "%RTK_BIN%" hook antigravity 2>nul
  if not errorlevel 1 exit /b 0
)
echo {"decision":"allow"}
