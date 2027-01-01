@echo off
chcp 65001 >nul
setlocal
set "RES_DIR=%~dp0.."

if exist "%RES_DIR%\app.asar" (
  if not exist "%RES_DIR%\app.orig.asar" (
    ren "%RES_DIR%\app.asar" "app.orig.asar"
    echo [已启用插件引导] 已将 app.asar 重命名为 app.orig.asar。
    echo 现在直接运行 红果开源播放器.exe 即可自动加载 resources\plugins 下的插件。
    pause
    exit /b 0
  )
)

if exist "%RES_DIR%\app.orig.asar" (
  if not exist "%RES_DIR%\app.asar" (
    ren "%RES_DIR%\app.orig.asar" "app.asar"
    echo [已停用插件引导] 已将 app.orig.asar 还原为 app.asar。
    echo 现在运行 红果开源播放器.exe 将以官方纯净模式启动。
    pause
    exit /b 0
  )
)

echo 未检测到可切换的 app.asar / app.orig.asar，请确认本脚本位于 resources\plugins 目录下。
pause
