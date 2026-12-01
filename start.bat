@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ====================================================
echo   Shipping Label Customizer - Local Backend
echo ====================================================
echo.

set "PY_CMD="
if exist "%~dp0venv\Scripts\python.exe" set "PY_CMD="%~dp0venv\Scripts\python.exe""
if not defined PY_CMD if exist "%~dp0.venv\Scripts\python.exe" set "PY_CMD="%~dp0.venv\Scripts\python.exe""
if not defined PY_CMD (
    where python >nul 2>&1
    if not errorlevel 1 set "PY_CMD=python"
)
if not defined PY_CMD (
    where py >nul 2>&1
    if not errorlevel 1 set "PY_CMD=py -3"
)
if not defined PY_CMD (
    for /d %%D in ("%LocalAppData%\Programs\Python\Python*" "C:\Python*") do (
        if exist "%%~fD\python.exe" set "PY_CMD="%%~fD\python.exe""
    )
)

if not defined PY_CMD (
    echo [ERROR] Python tidak ditemukan di komputer ini!
    echo Silakan install Python 3 dari python.org lalu centang "Add Python to PATH".
    pause
    exit /b 1
)

echo [INFO] Menggunakan Python: %PY_CMD%
%PY_CMD% -c "import uvicorn, fastapi, fitz, reportlab, pandas, httpx" >nul 2>&1
if errorlevel 1 (
    echo [INFO] Library backend belum lengkap. Menginstall requirements.txt...
    %PY_CMD% -m pip install -r "%~dp0requirements.txt"
)

echo Starting backend server on port 8001...
echo Please do not close this window while using the web application.
echo.

if /i "%PY_CMD%"=="python" (
    python -m uvicorn main:app --host 0.0.0.0 --port 8001 --reload
) else (
    %PY_CMD% -m uvicorn main:app --host 0.0.0.0 --port 8001 --reload
)

pause
