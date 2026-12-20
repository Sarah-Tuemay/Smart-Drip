# Creates the SmartDrip database user and database (run once).
# Usage, from the smartdrip folder:   powershell -ExecutionPolicy Bypass -File database\setup-database.ps1
# It asks for the password you chose for the "postgres" user when you installed PostgreSQL.

$psql = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
if (-not $psql) {
    Write-Host "psql.exe not found in C:\Program Files\PostgreSQL. Is PostgreSQL installed?" -ForegroundColor Red
    exit 1
}
Write-Host "Using $($psql.FullName)"
& $psql.FullName -h 127.0.0.1 -U postgres -d postgres -f "$PSScriptRoot\setup-database.sql"
if ($LASTEXITCODE -eq 0) {
    Write-Host "Done. Now start the backend: cd backend; npm start" -ForegroundColor Green
}
