@echo off
rem Abre comandos.ps1, que fica na mesma pasta. Tudo em uma linha: "atualizar" troca este arquivo enquanto ele roda.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0comandos.ps1" %* & if errorlevel 2 (exit /b 2) else if errorlevel 1 (exit /b 1) else (exit /b 0)
