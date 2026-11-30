@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\Test-FactoryWorker.ps1" -InstallStartup
set "RESULT=%ERRORLEVEL%"
echo.
if "%RESULT%"=="0" (
  echo [PASS] Factory Worker one-click test completed.
) else if "%RESULT%"=="2" (
  echo [PARTIAL] Some Factory capabilities are blocked or awaiting independent review.
) else (
  echo [FAIL] Factory Worker one-click test found a failure.
)
echo.
echo Open the latest report under %LOCALAPPDATA%\GCAN\Factory\reports
pause
exit /b %RESULT%
