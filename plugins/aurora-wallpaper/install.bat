@echo off
chcp 65001 >nul
setlocal

set "SRC=%~dp0"
if "%SRC:~-1%"=="\" set "SRC=%SRC:~0,-1%"
set "PLUGINS_DIR=%USERPROFILE%\.gemini\config\plugins"
set "DST=%PLUGINS_DIR%\aurora-wallpaper"

echo ================================================
echo   Install Antigravity Plugin: aurora-wallpaper
echo ================================================
echo.

if not exist "%SRC%\plugin.json" (
    echo [ERROR] plugin.json not found in %SRC%
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [WARN] Node.js not found in PATH. Please install Node.js before using this plugin.
    echo.
)

if not exist "%PLUGINS_DIR%" mkdir "%PLUGINS_DIR%"
if not exist "%DST%" mkdir "%DST%"

echo Copying plugin files to:
echo   %DST%
echo.

copy /Y "%SRC%\plugin.json" "%DST%\" >nul
copy /Y "%SRC%\mcp_config.json" "%DST%\" >nul
copy /Y "%SRC%\README.md" "%DST%\" >nul
xcopy "%SRC%\assets" "%DST%\assets\" /E /I /Y /Q >nul
xcopy "%SRC%\server" "%DST%\server\" /E /I /Y /Q >nul
xcopy "%SRC%\skills" "%DST%\skills\" /E /I /Y /Q >nul
xcopy "%SRC%\themes" "%DST%\themes\" /E /I /Y /Q >nul

echo [DONE] Installed aurora-wallpaper v3.0.0!
echo.
echo Next steps in Antigravity:
echo   1. Restart Antigravity (or refresh Plugins) and ensure "Aurora 多源动态壁纸" is enabled.
echo   2. Open Settings ^> Appearance ^> Preset and select "Wallpaper Engine · 动态壁纸".
echo   3. Say "打开壁纸切换面板" or open "壁纸切换" from the sidebar.
echo.
pause
