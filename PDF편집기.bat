@echo off
chcp 65001 >nul
cd /d "%~dp0"
title PDF Editor

echo.
echo   PDF 편집기를 시작합니다...
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [!] Node.js 가 설치되어 있지 않습니다.
  echo.
  echo       https://nodejs.org  에서 LTS 판을 받아 설치한 뒤
  echo       이 파일을 다시 실행해 주세요.
  echo.
  start "" "https://nodejs.org/ko"
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo   처음 실행이라 준비 작업을 합니다. 잠시만 기다려 주세요...
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo   [!] 준비 작업에 실패했습니다. 인터넷 연결을 확인해 주세요.
    pause
    exit /b 1
  )
)

echo   주소: http://localhost:3009
echo.
echo   이 창을 닫으면 프로그램도 함께 종료됩니다.
echo   ------------------------------------------------
echo.

rem 서버가 뜰 시간을 준 뒤 브라우저를 연다
start "" /b cmd /c "timeout /t 2 >nul & start "" "http://localhost:3009""

node server.js
