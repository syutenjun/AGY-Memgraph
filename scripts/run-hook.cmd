@echo off
setlocal
where node >nul 2>&1
if %errorlevel%==0 (
  node "%~dp0..\dist\hook.mjs" %*
  exit /b 0
)
set "MG_NODE="
if exist "%~dp0node-path.txt" (
  for /f "usebackq delims=" %%N in ("%~dp0node-path.txt") do set "MG_NODE=%%N"
)
if defined MG_NODE if exist "%MG_NODE%" (
  "%MG_NODE%" "%~dp0..\dist\hook.mjs" %*
  exit /b 0
)
if exist "%USERPROFILE%\.gemini\antigravity" (
  for /r "%USERPROFILE%\.gemini\antigravity" %%F in (node.exe) do (
    if exist "%%F" (
      "%%F" "%~dp0..\dist\hook.mjs" %*
      exit /b 0
    )
  )
)
echo {}
exit /b 0
