@echo off
cd /d "d:\AI\AUTOMATION REPLY THREADS"
echo Menjalankan Threads Auto-Reply Studio di http://localhost:3456 ...
start "" "http://localhost:3456"
node src/server.js
pause
