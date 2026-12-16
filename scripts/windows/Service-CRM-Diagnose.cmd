@echo off
chcp 65001 >nul
title Anywhere CRM 诊断
set "SERVICE_CRM_PACKAGE_ROOT=%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime\Diagnose-Service-CRM.ps1" -PackageRoot "%SERVICE_CRM_PACKAGE_ROOT%"
echo.
pause
