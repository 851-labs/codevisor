@echo off
setlocal
rem Git for Windows ships sh alongside git's cmd directory.
for %%G in (git.exe) do set "GIT_BIN=%%~dp$PATH:G..\bin"
if not exist "%GIT_BIN%\sh.exe" set "GIT_BIN=%ProgramFiles%\Git\bin"
set "PATH=%GIT_BIN%;%PATH%"
sh "%~dp0b" %*
