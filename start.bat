@echo off
title Mileage Claim Helper
echo Starting Mileage Claim Helper on http://localhost:8765 ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
pause
