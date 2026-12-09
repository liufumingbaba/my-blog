@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================
echo    Wanderer's Blog 一键发布到 GitHub
echo ========================================
echo.

git status -s
echo.

set /p msg="请输入本次更新说明（直接回车默认 update blog）: "
if "%msg%"=="" set msg=update blog

git add .
git commit -m "%msg%"
git push

echo.
echo ========================================
echo 推送完成！约 30 秒后访问 https://blog.wandereryjh.top 查看更新。
echo ========================================
pause
