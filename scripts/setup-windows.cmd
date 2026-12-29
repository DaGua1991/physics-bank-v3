@echo off
chcp 65001 >nul
title 物理题库 v3 · 一键部署
rem 物理题库 v3 · Windows 一键部署入口（实际逻辑在 setup-windows.cjs）
rem 用法：双击运行，或命令行 setup-windows.cmd [--bank-root 目录] [--skip-deps] [--no-start] [--no-pause]
node "%~dp0setup-windows.cjs" %*
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo.
  echo [提示] 部署未通过，退出码 %CODE%。请查看上方输出；异常排查见 README-Windows.md。
)
echo %*| findstr /i /c:"--no-pause" >nul 2>nul
if errorlevel 1 pause
exit /b %CODE%
