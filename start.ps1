# Starts Kube School at http://127.0.0.1:8300 (Ctrl+C to stop).
# Use  .\start.ps1 -Dev  to restart the backend when its code or a lesson changes.
param([switch]$Dev)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$python = "$root\backend\.venv\Scripts\python.exe"

if (-not (Test-Path "$root\backend\.venv\Scripts\uvicorn.exe")) {
    python -m venv "$root\backend\.venv"
    & $python -m pip install -q --disable-pip-version-check -r "$root\backend\requirements-dev.txt"
    if ($LASTEXITCODE -ne 0) { throw 'Installing the Python packages failed.' }
}
$reload = @(if ($Dev) { '--reload'; '--reload-dir'; "$root\backend"; '--reload-include'; '*.md' })
Write-Host 'Website: http://127.0.0.1:8300   API docs: http://127.0.0.1:8300/docs'
& $python -m uvicorn main:app --app-dir "$root\backend" --host 127.0.0.1 --port 8300 @reload
