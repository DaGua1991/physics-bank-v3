@echo off
chcp 65001 >nul
rem 物理题库 v3 · Windows 启动脚本（可放到「启动」文件夹实现开机自启）
rem 题库根目录由网页首次启动向导设置，不在这里写死。
setlocal
set "ROOT=%~dp0.."
set "PB3_STATE_DIR=%USERPROFILE%\.physics-bank-v3"
set "DSH_HOME=%PB3_STATE_DIR%\dsh"
rem P3-12 修复：与其它平台一致，清空 NODE_OPTIONS，避免外部注入的 Node 参数影响宿主。
set "NODE_OPTIONS="
if not exist "%PB3_STATE_DIR%" mkdir "%PB3_STATE_DIR%"
where node >nul 2>nul
if errorlevel 1 (
  echo 找不到 node，请先安装 Node.js 18+
  exit /b 1
)
start "physics-bank-v3" /min cmd /c node "%ROOT%\runtime\server.cjs" --port=8799
echo 已启动：http://127.0.0.1:8799/physics-bank-v2/
echo 首次打开请在网页里设置题库根目录。
endlocal
