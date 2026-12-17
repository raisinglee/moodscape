@echo off
rem Emotion Field - local preview launcher.
rem Command skeleton is pure ASCII so any console code page (936 / 65001) works.
rem Chinese tips are UTF-8 text stored as Base64 and printed by PowerShell.
cd /d "%~dp0"
set "TXT=W+mUmeivr10g5b2T5YmN55uu5b2V5rKh5pyJIGluZGV4Lmh0bWzvvIzml6Dms5XlkK/liqjmnI3liqHjgIJ86K+35oqKIOWQr+WKqC5iYXQg5pS+5Zyo6Kej5Y6L5ZCO55qE5rqQ56CB5YyF5qC555uu5b2V77yI5LiOIGluZGV4Lmh0bWwg5ZCM57qn77yJ5YaN5Y+M5Ye744CCfO+8iOS4iuaWuSBESVIg5LiA6KGM5piv5b2T5YmN55uu5b2V77yM6K+356Gu6K6k6Lev5b6E5peg6K+v77yJfFvplJnor69dIOayoeacieajgOa1i+WIsCBQeXRob27vvIhweXRob24g5ZKMIHB5IOmDveS4jeWPr+eUqO+8ie+8jOaXoOazleWQr+WKqOacrOWcsOacjeWKoeWZqOOAgnzor7flhYjlronoo4UgUHl0aG9uIDPvvJpodHRwczovL3d3dy5weXRob24ub3JnL2Rvd25sb2Fkcy985a6J6KOF5pe26K+35Yu+6YCJIEFkZCBQeXRob24gdG8gUEFUSO+8jOijheWlveWQjumHjeaWsOWPjOWHu+acrOaWh+S7tuOAgnzmg4Xnu6rlo7DlnLogLSDmnKzlnLDpooTop4jmnI3liqF8MiDnp5LlkI7oh6rliqjmiZPlvIAgaHR0cDovL2xvY2FsaG9zdDo4MDAwL2luZGV4Lmh0bWzvvJvmjIkgQ3RybCtDIOaIluWFs+mXreacrOeql+WPo+WNs+WPr+WBnOatouacjeWKoeOAgnzmnI3liqHlt7LlgZzmraLjgILmjInku7vmhI/plK7lhbPpl63nqpflj6PjgII="

if exist "index.html" goto :has_index
call :say 0
call :say 1
echo   DIR: %CD%
call :say 2
echo.
pause
exit /b 1

:has_index
set "PYCMD="
where python >nul 2>nul
if %errorlevel%==0 goto :use_python
where py >nul 2>nul
if %errorlevel%==0 goto :use_py
goto :no_python

:no_python
call :say 3
call :say 4
call :say 5
echo.
pause
exit /b 1

:use_python
set "PYCMD=python"
goto :run

:use_py
set "PYCMD=py"
goto :run

:run
call :say 6
echo --------------------------------------------------------
echo   DIR: %CD%
echo   CMD: %PYCMD% -m http.server 8000
call :say 7
echo --------------------------------------------------------
echo.
start "" /min cmd /c "ping -n 3 127.0.0.1 >nul & start http://localhost:8000/index.html"
%PYCMD% -m http.server 8000
echo.
call :say 8
pause >nul
exit /b

:say
powershell -NoProfile -Command "$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('%TXT%')).Split('|'); [Console]::WriteLine($a[%~1])"
exit /b
