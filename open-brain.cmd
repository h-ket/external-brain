@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title 外置大脑

where node >nul 2>nul
if errorlevel 1 goto missing_node
where npm.cmd >nul 2>nul
if errorlevel 1 goto missing_npm

node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 22 || (major === 22 && minor >= 5) ? 0 : 1)"
if errorlevel 1 goto old_node

if exist "node_modules\next\dist\bin\next" goto launch
echo.
echo [外置大脑] 首次运行：正在安装依赖，可能需要一两分钟...
echo.
call npm.cmd ci --no-audit --no-fund
if errorlevel 1 goto install_failed

:launch
node scripts\open.mjs %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" exit /b 0
echo.
echo [外置大脑] 启动失败，退出码 %EXIT_CODE%。请查看上方日志。
pause
exit /b %EXIT_CODE%

:missing_node
echo.
echo [外置大脑] 没有找到 Node.js。请安装 Node.js 22.5 或更新版本后重新双击此文件。
echo 下载地址：https://nodejs.org/
pause
exit /b 1

:missing_npm
echo.
echo [外置大脑] 没有找到 npm.cmd。请确认 Node.js 安装完整并重新打开终端后再试。
pause
exit /b 1

:old_node
echo.
echo [外置大脑] 当前 Node.js 版本过旧。需要 Node.js 22.5 或更新版本。
node --version
pause
exit /b 1

:install_failed
echo.
echo [外置大脑] 依赖安装失败。请检查网络连接后重新双击此文件。
pause
exit /b 1
