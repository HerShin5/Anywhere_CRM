@echo off
chcp 65001 >nul
title 停止 Anywhere CRM
set "SERVICE_CRM_PACKAGE_ROOT=%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime\Stop-Service-CRM.ps1" -PackageRoot "%SERVICE_CRM_PACKAGE_ROOT%"
if errorlevel 1 pause
