<#
.SYNOPSIS
  Create a PostgreSQL backup, restore it into a disposable loopback database,
  and verify that core row counts match.

.DESCRIPTION
  A backup is not trustworthy until a restore has been verified. This script:

    1. refuses a non-loopback source unless -ConfirmProduction is passed;
    2. refuses a non-loopback verification database;
    3. dumps the source with pg_dump --format=custom;
    4. records the SHA-256 and size of the dump;
    5. creates (or with -CleanVerify resets) the verification database;
    6. restores the dump with pg_restore;
    7. compares core table row counts between source and restore.

  Connection URLs are parsed into host/port/user/database and the password is
  passed through PGPASSWORD. The URL is never printed and never placed on a
  command line. The script does not read .env.

.PARAMETER SourceUrl
  postgres:// or postgresql:// URL of the database to back up.

.PARAMETER BackupPath
  Destination .dump file. The file must not already exist.

.PARAMETER VerifyUrl
  postgres:// URL of an empty loopback database used for the restore test.

.PARAMETER PgBin
  Optional PostgreSQL bin directory, for example
  'C:\Program Files\PostgreSQL\16\bin'.

.PARAMETER ConfirmProduction
  Required when the source is not loopback.

.PARAMETER CleanVerify
  Drop and recreate the public schema in the verification database if it is
  not empty.

.PARAMETER DropVerifyDatabase
  Drop the verification database after a successful check.

.EXAMPLE
  .\scripts\backup-verify.ps1 `
    -SourceUrl 'postgres://postgres:postgres@127.0.0.1:5432/derrick_source' `
    -BackupPath "$env:TEMP\derrick-source.dump" `
    -VerifyUrl 'postgres://postgres:postgres@127.0.0.1:5432/derrick_verify' `
    -CleanVerify -DropVerifyDatabase
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$SourceUrl,
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [Parameter(Mandatory = $true)][string]$VerifyUrl,
    [string]$PgBin = '',
    [switch]$ConfirmProduction,
    [switch]$CleanVerify,
    [switch]$DropVerifyDatabase
)

$ErrorActionPreference = 'Stop'

function Parse-DbUrl {
    param([string]$Value, [string]$Label)
    try { $uri = [System.Uri]$Value } catch { throw "$Label is not a valid URL." }
    if ($uri.Scheme -notin @('postgres', 'postgresql')) {
        throw "$Label must be a postgres:// or postgresql:// URL."
    }
    if (-not $uri.UserInfo) { throw "$Label must include a user name." }
    $parts = $uri.UserInfo.Split(':', 2)
    $user = [System.Uri]::UnescapeDataString($parts[0])
    $password = if ($parts.Length -gt 1) { [System.Uri]::UnescapeDataString($parts[1]) } else { '' }
    $database = $uri.AbsolutePath.TrimStart('/')
    if (-not $database) { throw "$Label must include a database name." }
    $port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
    $query = @{}
    if ($uri.Query) {
        foreach ($pair in $uri.Query.TrimStart('?').Split('&')) {
            if (-not $pair) { continue }
            $kv = $pair.Split('=', 2)
            $query[[System.Uri]::UnescapeDataString($kv[0])] = if ($kv.Length -gt 1) { [System.Uri]::UnescapeDataString($kv[1]) } else { '' }
        }
    }
    return [pscustomobject]@{
        Host = $uri.Host
        Port = $port
        User = $user
        Password = $password
        Database = $database
        Query = $query
    }
}

function Find-Tool {
    param([string]$Name)
    if ($PgBin) {
        foreach ($candidate in @((Join-Path $PgBin ($Name + '.exe')), (Join-Path $PgBin $Name))) {
            if (Test-Path $candidate) { return $candidate }
        }
    }
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    throw "Could not find $Name. Install PostgreSQL client tools or pass -PgBin 'C:\Program Files\PostgreSQL\16\bin'."
}

function Test-Loopback {
    param([string]$HostName)
    return $HostName -in @('localhost', '127.0.0.1', '::1', '[::1]')
}

function Get-SslMode {
    param($Db)
    if ($Db.Query.ContainsKey('sslmode')) { return $Db.Query['sslmode'] }
    if (Test-Loopback $Db.Host) { return 'disable' }
    return 'require'
}

# Runs a native PostgreSQL tool without letting its stderr output terminate the
# script under $ErrorActionPreference = 'Stop'. The exit code is authoritative.
function Invoke-Native {
    param([string]$FilePath, [string[]]$Arguments)
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $FilePath @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorAction
    }
    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = ($output | Out-String).Trim()
    }
}

function Invoke-PsqlDatabase {
    param([string]$Psql, $Db, [string]$Database, [string]$Sql)
    $previousPassword = $env:PGPASSWORD
    $previousSslMode = $env:PGSSLMODE
    try {
        $env:PGPASSWORD = $Db.Password
        $env:PGSSLMODE = Get-SslMode $Db
        $result = Invoke-Native -FilePath $Psql -Arguments @(
            '-h', $Db.Host, '-p', "$($Db.Port)", '-U', $Db.User, '-d', $Database,
            '-v', 'ON_ERROR_STOP=1', '-tAc', $Sql
        )
        if ($result.ExitCode -ne 0) { throw "psql failed: $($result.Output)" }
        return $result.Output
    } finally {
        $env:PGPASSWORD = $previousPassword
        $env:PGSSLMODE = $previousSslMode
    }
}

function Invoke-Psql {
    param([string]$Psql, $Db, [string]$Sql)
    return Invoke-PsqlDatabase -Psql $Psql -Db $Db -Database $Db.Database -Sql $Sql
}

function Quote-Identifier {
    param([string]$Value)
    return '"' + $Value.Replace('"', '""') + '"'
}

function Get-TableCounts {
    param([string]$Psql, $Db)
    $tables = @('customers', 'vehicle_requests', 'vehicle_request_distributions', 'whatsapp_messages')
    $result = @{}
    foreach ($table in $tables) {
        $exists = Invoke-Psql -Psql $Psql -Db $Db -Sql "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='$table'"
        if ($exists -eq '1') {
            $result[$table] = [int](Invoke-Psql -Psql $Psql -Db $Db -Sql "SELECT count(*) FROM $table")
        } else {
            $result[$table] = $null
        }
    }
    return $result
}

$source = Parse-DbUrl -Value $SourceUrl -Label 'SourceUrl'
$verify = Parse-DbUrl -Value $VerifyUrl -Label 'VerifyUrl'
$sourceLoopback = Test-Loopback $source.Host
$verifyLoopback = Test-Loopback $verify.Host

if (-not $sourceLoopback -and -not $ConfirmProduction) {
    throw 'Refusing a non-loopback source without -ConfirmProduction. Review the target and take a backup first.'
}
if (-not $verifyLoopback) {
    throw 'VerifyUrl must be a loopback database. Never restore a test backup into a remote database.'
}
if ($source.Host -eq $verify.Host -and $source.Port -eq $verify.Port -and $source.Database -eq $verify.Database) {
    throw 'SourceUrl and VerifyUrl must point to different databases.'
}

$psql = Find-Tool 'psql'
$pgDump = Find-Tool 'pg_dump'
$pgRestore = Find-Tool 'pg_restore'

$backupDirectory = Split-Path -Parent $BackupPath
if ($backupDirectory -and -not (Test-Path $backupDirectory)) {
    New-Item -ItemType Directory -Path $backupDirectory | Out-Null
}
if (Test-Path $BackupPath) {
    throw "Backup file already exists: $BackupPath. Choose a new path so an earlier backup is never overwritten."
}

Write-Host "[backup] source: $($source.Host):$($source.Port)/$($source.Database) (loopback=$sourceLoopback)"
Write-Host "[backup] verify: $($verify.Host):$($verify.Port)/$($verify.Database)"

# Prepare the verification database before dumping. A misconfigured target then
# fails fast without leaving a dump file behind, and no production dump is taken
# until the restore destination is known to be ready.
$exists = Invoke-PsqlDatabase -Psql $psql -Db $verify -Database 'postgres' -Sql "SELECT 1 FROM pg_database WHERE datname = '$($verify.Database.Replace("'", "''"))'"
if ($exists -eq '1') {
    $tableCount = [int](Invoke-Psql -Psql $psql -Db $verify -Sql "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
    if ($tableCount -gt 0 -and -not $CleanVerify) {
        throw "Verification database is not empty ($tableCount public tables). Pass -CleanVerify to reset it."
    }
    if ($CleanVerify) {
        Write-Host "[backup] resetting verification schema..."
        Invoke-Psql -Psql $psql -Db $verify -Sql 'SET client_min_messages TO WARNING; DROP SCHEMA public CASCADE; CREATE SCHEMA public;' | Out-Null
    }
} else {
    Write-Host "[backup] creating verification database..."
    Invoke-PsqlDatabase -Psql $psql -Db $verify -Database 'postgres' -Sql "CREATE DATABASE $(Quote-Identifier $verify.Database)" | Out-Null
}

$sourceCounts = Get-TableCounts -Psql $psql -Db $source
Write-Host "[backup] dumping..."
$previousPassword = $env:PGPASSWORD
$previousSslMode = $env:PGSSLMODE
try {
    $env:PGPASSWORD = $source.Password
    $env:PGSSLMODE = Get-SslMode $source
    $dumpResult = Invoke-Native -FilePath $pgDump -Arguments @(
        '-h', $source.Host, '-p', "$($source.Port)", '-U', $source.User, '-d', $source.Database,
        '--format=custom', '--no-owner', '--no-acl', '--file', $BackupPath
    )
    if ($dumpResult.ExitCode -ne 0) { throw "pg_dump failed: $($dumpResult.Output)" }
} finally {
    $env:PGPASSWORD = $previousPassword
    $env:PGSSLMODE = $previousSslMode
}

$backupFile = Get-Item -Path $BackupPath
$backupHash = (Get-FileHash -Algorithm SHA256 -Path $BackupPath).Hash
Write-Host "[backup] bytes: $($backupFile.Length)"
Write-Host "[backup] sha256: $backupHash"

Write-Host "[backup] restoring..."
$previousPassword = $env:PGPASSWORD
$previousSslMode = $env:PGSSLMODE
try {
    $env:PGPASSWORD = $verify.Password
    $env:PGSSLMODE = Get-SslMode $verify
    $restoreResult = Invoke-Native -FilePath $pgRestore -Arguments @(
        '-h', $verify.Host, '-p', "$($verify.Port)", '-U', $verify.User, '-d', $verify.Database,
        '--no-owner', '--no-acl', '--clean', '--if-exists', $BackupPath
    )
    if ($restoreResult.ExitCode -ne 0) { throw "pg_restore failed: $($restoreResult.Output)" }
} finally {
    $env:PGPASSWORD = $previousPassword
    $env:PGSSLMODE = $previousSslMode
}

$verifyCounts = Get-TableCounts -Psql $psql -Db $verify
$mismatches = @()
foreach ($key in @('customers', 'vehicle_requests', 'vehicle_request_distributions', 'whatsapp_messages')) {
    $sourceValue = $sourceCounts[$key]
    $verifyValue = $verifyCounts[$key]
    if ($sourceValue -ne $verifyValue) {
        $mismatches += "$key source=$sourceValue restore=$verifyValue"
    }
}
if ($mismatches.Count -gt 0) {
    throw "Restored row counts do not match: $($mismatches -join '; ')"
}

Write-Host "[backup] restore verified."
Write-Host "[backup] customers=$($sourceCounts['customers']) requests=$($sourceCounts['vehicle_requests']) distributions=$($sourceCounts['vehicle_request_distributions']) messages=$($sourceCounts['whatsapp_messages'])"
Write-Host "[backup] SHA256 $backupHash"

if ($DropVerifyDatabase) {
    Write-Host "[backup] dropping verification database..."
    Invoke-PsqlDatabase -Psql $psql -Db $verify -Database 'postgres' -Sql "DROP DATABASE $(Quote-Identifier $verify.Database) WITH (FORCE)" | Out-Null
}
