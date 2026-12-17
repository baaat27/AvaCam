@echo off
chcp 65001 > nul
setlocal
cd /d "%~dp0"
title AvaCam

echo ============================================
echo   AvaCam を起動します
echo   この黒い画面は、使い終わるまで閉じないでください
echo ============================================
echo.

rem ---- Node.js が入っているか確認 ----
where node > nul 2>&1
if errorlevel 1 (
  echo [エラー] Node.js が見つかりません。
  echo README の「1. 準備」に従って Node.js をインストールしてから、もう一度実行してください。
  pause
  exit /b 1
)

rem ---- 初回だけ、必要なライブラリをインストール ----
if not exist "node_modules" (
  echo 初回のため、必要なライブラリをインストールします（数分かかることがあります）...
  call npm install
  if errorlevel 1 (
    echo [エラー] インストールに失敗しました。インターネット接続を確認して、もう一度実行してください。
    pause
    exit /b 1
  )
)

rem ---- 顔検出モデルがあるか確認 ----
if not exist "public\mediapipe\face_landmarker.task" (
  echo [エラー] public\mediapipe\face_landmarker.task がありません。
  echo README の「トラブル対処」を確認してください。
  pause
  exit /b 1
)
if not exist "public\mediapipe\wasm" (
  call node scripts\copy-mediapipe.mjs
)

rem ---- Chrome の場所を探す ----
set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined CHROME (
  echo [エラー] Google Chrome が見つかりません。Chrome をインストールしてから、もう一度実行してください。
  pause
  exit /b 1
)

rem ---- アプリのサーバーを起動（この PC の中だけで動きます） ----
echo アプリのサーバーを起動しています...
start "AvaCam サーバー" /min cmd /c "npm run dev"

rem ---- サーバーの準備ができるまで待つ（最大 60 秒） ----
set /a WAITED=0
:wait_server
curl.exe -s -o nul http://127.0.0.1:5173/ > nul 2>&1
if not errorlevel 1 goto server_ready
set /a WAITED+=1
if %WAITED% geq 60 (
  echo [エラー] サーバーが起動しませんでした。タスクバーの「AvaCam サーバー」の画面に出ているメッセージを確認してください。
  pause
  exit /b 1
)
timeout /t 1 /nobreak > nul
goto wait_server

:server_ready
echo サーバーの準備ができました。アプリの画面を開きます。

rem ---- Chrome を「アプリモード」で開く ----
rem  --user-data-dir             : ふだんの Chrome とは別の設定で起動（下の設定を確実に効かせるため）
rem  --disable-backgrounding-occluded-windows ほか :
rem      ウィンドウが他のウィンドウに隠れても処理を止めない（OBS の映像が固まるのを防ぐ）
start "" "%CHROME%" ^
  --app=http://127.0.0.1:5173/ ^
  --user-data-dir="%~dp0.chrome-profile" ^
  --window-size=1600,760 ^
  --no-first-run ^
  --no-default-browser-check ^
  --disable-backgrounding-occluded-windows ^
  --disable-renderer-backgrounding ^
  --disable-background-timer-throttling

echo.
echo AvaCam の画面が開きました。
echo 終了するときは、AvaCam の画面を閉じてから、この画面で何かキーを押してください。
pause > nul

rem ---- サーバーを終了 ----
for /f "tokens=5" %%p in ('netstat -ano ^| findstr "127.0.0.1:5173" ^| findstr "LISTENING"') do taskkill /pid %%p /t /f > nul 2>&1
endlocal
