@echo off
setlocal EnableDelayedExpansion
title YConnect Launcher
cd /d "%~dp0"
set "SYS=%SystemRoot%\System32"

echo.
echo  ============================================================
echo   YConnect - Explorer ^& Remote PC Control
echo  ============================================================
echo.

REM Locate Spid3r compiler/runtime (PATH first, then default user install).
set "SPID3R_BIN="
"%SYS%\where.exe" spid3r >nul 2>&1
if not errorlevel 1 (
    set "SPID3R_BIN=spid3r"
) else if exist "%LOCALAPPDATA%\Programs\Spid3r\spid3r.exe" (
    set "SPID3R_BIN=%LOCALAPPDATA%\Programs\Spid3r\spid3r.exe"
)

if defined SPID3R_BIN (
    echo  Starting YConnect from source ^(live workspace^)...
    echo  Desktop UI : opening YConnect window
    echo  Browser UI : http://127.0.0.1:47880/  ^(or http://^<your-pc-ip^>:47880/^)
    echo  Downloads  : %USERPROFILE%\Downloads
    echo.
    if not exist "bin\yconnect-input.exe" (
        echo  [note] bin\yconnect-input.exe not found - building input helper...
        "%SPID3R_BIN%" build src\adapters\input_agent.matrix -o bin\yconnect-input.exe --link-lib user32 --release
        if errorlevel 1 (
            echo  [warn] Input helper build failed. Remote control may be unavailable.
        )
        echo.
    )
    REM Stop any previous YConnect (source, portable or installed copy) that is
    REM still holding the YConnect ports, otherwise the new instance cannot bind
    REM and every pairing link stays dead.
    call :stopports
    REM If an older instance is still holding data\instance.lock, restart it so
    REM you always run the latest source code from this workspace.
    if exist "data\instance.lock" (
        set /p OLD_PID=<"data\instance.lock"
        if defined OLD_PID (
            "%SYS%\tasklist.exe" /FI "PID eq !OLD_PID!" 2>nul | "%SYS%\find.exe" "!OLD_PID!" >nul
            if not errorlevel 1 (
                echo  [note] Restarting previous YConnect instance ^(PID !OLD_PID!^)...
                "%SYS%\taskkill.exe" /PID !OLD_PID! /T /F >nul 2>&1
            )
        )
    )
    call :waitports
    start "" "%SPID3R_BIN%" gui src\main.matrix --html ui\desktop\index.html %*
    echo  Waiting for YConnect to come up...
    set "READY="
    for /l %%I in (1,1,60) do (
        if not defined READY (
            "%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" /c:":47880 " | "%SYS%\findstr.exe" /c:"LISTENING" >nul 2>&1
            if not errorlevel 1 (
                set "READY=1"
            ) else (
                "%SYS%\ping.exe" -n 2 127.0.0.1 >nul
            )
        )
    )
    echo.
    if defined READY (
        echo  YConnect is ready.
        echo  In the YConnect window click "Pair device", copy the link, then open it in your browser.
        echo  The link works while that pairing window is open ^(3 minutes^) and YConnect stays running.
    ) else (
        echo  [warn] YConnect did not start listening on port 47880 within 60 seconds.
        echo  Check the YConnect window for an error, then run this file again.
        pause
    )
    exit /b 0
)

REM Fallback: built portable exe or installed copy if Spidr is not installed.
if exist "dist\YConnect-0.1.0-win-x64\YConnect.exe" (
    echo  [warn] Spidr not found; starting older prebuilt exe from dist\...
    call :stopports
    call :waitports
    start "" "dist\YConnect-0.1.0-win-x64\YConnect.exe" %*
    exit /b 0
)

if exist "%LOCALAPPDATA%\Programs\YConnect\YConnect.exe" (
    echo  [warn] Spidr not found; starting installed YConnect.exe...
    call :stopports
    call :waitports
    start "" "%LOCALAPPDATA%\Programs\YConnect\YConnect.exe" %*
    exit /b 0
)

echo  [error] Neither Spidr nor YConnect.exe was found.
echo  Install Spidr 1.7.2+ or run tools\build.ps1 first.
echo.
pause
exit /b 1

:stopports
for %%P in (47800 47801 47802 47880 47881) do (
    for /f "tokens=5" %%A in ('netstat -ano ^| "%SYS%\findstr.exe" /c:":%%P " ^| "%SYS%\findstr.exe" /c:"LISTENING"') do (
        if not "%%A"=="0" (
            echo  [note] Stopping a previous YConnect listener on port %%P ^(PID %%A^)...
            "%SYS%\taskkill.exe" /PID %%A /T /F >nul 2>&1
        )
    )
)
exit /b 0

:waitports
for /l %%I in (1,1,20) do (
    set "BUSY="
    for %%P in (47800 47802 47880 47881) do (
        "%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" /c:":%%P " | "%SYS%\findstr.exe" /c:"LISTENING" >nul 2>&1
        if not errorlevel 1 set "BUSY=1"
    )
    if not defined BUSY exit /b 0
    "%SYS%\ping.exe" -n 2 127.0.0.1 >nul
)
exit /b 0
