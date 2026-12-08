@echo off
chcp 65001 >nul
echo 正在关闭旧版本...
taskkill /f /im NRSeedEditor.exe >nul 2>&1
timeout /t 3 >nul
cd /d "%~dp0"
if not exist "dist\_new\NRSeedEditor\NRSeedEditor.exe" (
  echo 新版本没找到：dist\_new\NRSeedEditor\NRSeedEditor.exe
  pause & exit /b 1
)
if exist "dist\NRSeedEditor" move /y "dist\NRSeedEditor" "dist\_old_%RANDOM%" >nul
move /y "dist\_new\NRSeedEditor" "dist\NRSeedEditor" >nul
echo 已切换到新版本，正在启动...
start "" "dist\NRSeedEditor\NRSeedEditor.exe"
exit /b 0
