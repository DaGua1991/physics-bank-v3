@echo off
chcp 65001 >nul
rem 物理题库 v3 · Windows 公共 Python 依赖安装/校验（实际逻辑在 deps-python.cjs）
rem 用法：deps-python.cmd [--check]
node "%~dp0deps-python.cjs" %*
exit /b %ERRORLEVEL%
