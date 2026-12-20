@echo off
setlocal
title Aurelium AI - Local Backend
cd /d "%~dp0backend"

rem ---- Find a Python 3.9+ that actually runs ----------------------------------
rem (skips broken launcher entries, e.g. a Python that was uninstalled)
set "PY="
for %%V in (3.12 3.11 3.13 3.14 3.10 3.9 3) do if not defined PY call :try py -%%V
if not defined PY call :try python
if not defined PY call :try python3
if not defined PY for /d %%D in ("%LocalAppData%\Programs\Python\Python3*") do if not defined PY call :try "%%~fD\python.exe"
if not defined PY for /d %%D in ("%ProgramFiles%\Python3*") do if not defined PY call :try "%%~fD\python.exe"
if not defined PY for /d %%D in ("C:\Python3*") do if not defined PY call :try "%%~fD\python.exe"

if not defined PY goto :nopython

echo Using Python:
%PY% --version

rem ---- Throw away a half-built or broken environment --------------------------
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import sys" >nul 2>nul
  if errorlevel 1 (
    echo The existing Python environment is broken, rebuilding it...
    rmdir /s /q ".venv"
  )
)
if exist ".venv" if not exist ".venv\Scripts\python.exe" rmdir /s /q ".venv"

if not exist ".env" copy ".env.example" ".env" >nul

rem ---- First run: create the environment and install packages ---------------
if not exist ".venv\Scripts\python.exe" (
  echo.
  echo First run: setting up the Python environment. This takes a minute or two...
  %PY% -m venv .venv
  if errorlevel 1 goto :venvfail
  ".venv\Scripts\python.exe" -m pip install --upgrade pip
  ".venv\Scripts\python.exe" -m pip install -r requirements-local.txt
  if errorlevel 1 goto :pipfail
)

rem ---- Make sure every package the current version needs is installed --------
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, dotenv, httpx, google.genai" >nul 2>nul
if errorlevel 1 (
  echo Installing the packages this version needs...
  ".venv\Scripts\python.exe" -m pip install -r requirements-local.txt
  if errorlevel 1 goto :pipfail
)

echo.
echo Aurelium AI backend starting on http://127.0.0.1:8787
echo Keep this window open while you use the extension. Press Ctrl+C to stop.
echo.
".venv\Scripts\python.exe" -m src.server
pause
exit /b 0

rem ---- Helpers ---------------------------------------------------------------
:try
%* -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=%*"
exit /b 0

:nopython
echo.
echo No working Python 3.9 or newer was found on this PC.
echo Your "py" launcher may still point to a Python that was removed, such as C:\Python314.
echo.
echo Fix: install Python 3.12 from the page that is opening now.
echo During setup tick "Add python.exe to PATH", then run this file again.
start "" https://www.python.org/downloads/release/python-3128/
pause
exit /b 1

:venvfail
echo.
echo Could not create the Python environment with: %PY%
echo Try reinstalling Python 3.12 from python.org, tick "Add python.exe to PATH", and run this file again.
if exist ".venv" rmdir /s /q ".venv"
pause
exit /b 1

:pipfail
echo.
echo Installing the Python packages failed. Check your internet connection and run this file again.
echo If it keeps failing, copy the red error text above and send it over.
if exist ".venv" rmdir /s /q ".venv"
pause
exit /b 1
