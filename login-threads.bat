@echo off
cd /d "d:\AI\AUTOMATION REPLY THREADS"
echo Membersihkan lockfile lama jika ada...
del /f /q "d:\AI\AUTOMATION REPLY THREADS\data\threads-chrome-profile\lockfile" 2>nul
del /f /q "d:\AI\AUTOMATION REPLY THREADS\data\threads-chrome-profile\SingletonLock" 2>nul

echo Membuka Google Chrome untuk Threads (Port 9222)...
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="d:\AI\AUTOMATION REPLY THREADS\data\threads-chrome-profile" --no-first-run --no-default-browser-check --start-maximized "https://www.threads.com/"

echo.
echo Jendela Chrome sudah diluncurkan. Jika sudah terbuka, biarkan Chrome tetap terbuka.
echo Tekan tombol apa saja untuk menutup jendela terminal ini...
pause >nul
