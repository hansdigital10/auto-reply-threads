@echo off
cd /d "d:\AI\AUTOMATION REPLY THREADS"
del /f /q "d:\AI\AUTOMATION REPLY THREADS\data\threads-chrome-profile\lockfile" 2>nul
del /f /q "d:\AI\AUTOMATION REPLY THREADS\data\threads-chrome-profile\SingletonLock" 2>nul
echo Menjalankan Threads Auto-Reply Studio di http://localhost:3456 ...
echo JANGAN TUTUP jendela terminal ini selama aplikasi dipakai.
start "" cmd /c "timeout /t 2 /nobreak >nul && start "" http://localhost:3456"
"C:\Program Files\nodejs\node.exe" src/server.js
pause
