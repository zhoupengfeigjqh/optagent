@echo off
rem Start knowledge-service locally on Windows without Docker (uses .venv + .env.local).
rem Double-click this file, or run in cmd:  start-local.bat
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] .venv not found. First run:
  echo   "C:\Users\Administrator\.workbuddy\binaries\python\versions\3.13.12\python.exe" -m venv .venv
  echo   .venv\Scripts\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cpu
  echo   .venv\Scripts\python.exe -m pip install -r requirements.txt -i https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com
  pause
  exit /b 1
)
if not exist ".env.local" (
  echo [WARN] .env.local not found: will use defaults (Milvus at 127.0.0.1:19530). Copy .env.example to .env.local and edit it.
)
echo Starting knowledge-service on http://127.0.0.1:8105 (REST + MCP /mcp)...
".venv\Scripts\python.exe" -m app.main
pause
