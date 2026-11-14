<#
.SYNOPSIS
  Load and validate the production database target from .env for one explicit
  migration command.

.DESCRIPTION
  Dot-source this script so the environment changes apply to the current shell:

      . .\scripts\load-prod-env.ps1 -ExpectedProjectRef <project-ref>

  It reads exactly one SUPABASE_DB_URL line, trims quotes, validates the URL,
  checks that the user/project reference matches the expected Supabase project,
  cross-checks SUPABASE_URL when present, and prints a redacted target.

  It then sets DB_ENGINE=postgres and SUPABASE_DB_URL in the current process and
  removes DATABASE_URL, so the migration cannot silently prefer a different
  connection string. The password is never printed.

  Remove the variables after the command:

      Remove-Item Env:SUPABASE_DB_URL, Env:DB_ENGINE

.PARAMETER EnvFile
  Path to the env file. Defaults to .env in the current directory.

.PARAMETER ExpectedProjectRef
  The Supabase project reference the target must belong to, for example
  zeyucmddrkygaoapeijd.
#>
[CmdletBinding()]
param(
    [string]$EnvFile = (Join-Path (Get-Location) '.env'),
    [Parameter(Mandatory = $true)][string]$ExpectedProjectRef
)

$ErrorActionPreference = 'Stop'

if ($MyInvocation.InvocationName -ne '.') {
    throw 'Dot-source this script so the environment changes persist: . .\scripts\load-prod-env.ps1 -ExpectedProjectRef <ref>'
}

if (-not (Test-Path -LiteralPath $EnvFile)) {
    throw "Env file not found: $EnvFile"
}

$dbUrlLines = @(Get-Content -LiteralPath $EnvFile | Where-Object { $_ -match '^\s*SUPABASE_DB_URL\s*=' })
if ($dbUrlLines.Count -eq 0) {
    throw 'SUPABASE_DB_URL is not set in the env file.'
}
if ($dbUrlLines.Count -gt 1) {
    throw "SUPABASE_DB_URL appears $($dbUrlLines.Count) times in the env file; refusing an ambiguous target."
}

$value = ($dbUrlLines[0] -replace '^\s*SUPABASE_DB_URL\s*=\s*', '').Trim()
if ($value.Length -ge 2) {
    $first = $value.Substring(0, 1)
    $last = $value.Substring($value.Length - 1, 1)
    if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
        $value = $value.Substring(1, $value.Length - 2)
    }
}
if (-not $value) {
    throw 'SUPABASE_DB_URL is empty.'
}

try {
    $uri = [System.Uri]$value
} catch {
    throw 'SUPABASE_DB_URL is not a valid URL.'
}
if ($uri.Scheme -notin @('postgres', 'postgresql')) {
    throw 'SUPABASE_DB_URL must be a postgres:// or postgresql:// URL.'
}
if (-not $uri.UserInfo) {
    throw 'SUPABASE_DB_URL must include a user name.'
}

$userInfo = $uri.UserInfo.Split(':', 2)
$user = [System.Uri]::UnescapeDataString($userInfo[0])
$password = if ($userInfo.Length -gt 1) { [System.Uri]::UnescapeDataString($userInfo[1]) } else { '' }
if (-not $password) {
    throw 'SUPABASE_DB_URL must include a password.'
}

$database = $uri.AbsolutePath.TrimStart('/')
if (-not $database) {
    throw 'SUPABASE_DB_URL must include a database name.'
}
$port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }

$projectRef = $null
if ($user -match '^postgres\.([a-z0-9]+)$') {
    $projectRef = $Matches[1]
} elseif ($uri.Host -match '^db\.([a-z0-9]+)\.supabase\.co$') {
    $projectRef = $Matches[1]
}
if (-not $projectRef) {
    throw 'SUPABASE_DB_URL does not identify a Supabase project (expected postgres.<ref>@pooler or db.<ref>.supabase.co).'
}
if ($projectRef -ne $ExpectedProjectRef) {
    throw "Project reference mismatch: URL has '$projectRef', expected '$ExpectedProjectRef'. Refusing to load the target."
}

# SUPABASE_URL is a public project URL, not a secret. Cross-check it when present.
$supabaseUrlLines = @(Get-Content -LiteralPath $EnvFile | Where-Object { $_ -match '^\s*SUPABASE_URL\s*=' })
if ($supabaseUrlLines.Count -gt 1) {
    throw "SUPABASE_URL appears $($supabaseUrlLines.Count) times in the env file; refusing an ambiguous project."
}
if ($supabaseUrlLines.Count -eq 1) {
    $supabaseUrl = ($supabaseUrlLines[0] -replace '^\s*SUPABASE_URL\s*=\s*', '').Trim().Trim('"').Trim("'")
    try {
        $supabaseHost = ([System.Uri]$supabaseUrl).Host
    } catch {
        throw 'SUPABASE_URL is not a valid URL.'
    }
    if ($supabaseHost -match '^([a-z0-9]+)\.supabase\.co$') {
        if ($Matches[1] -ne $ExpectedProjectRef) {
            throw "SUPABASE_URL project reference '$($Matches[1])' does not match expected '$ExpectedProjectRef'."
        }
    }
}

$env:DB_ENGINE = 'postgres'
$env:SUPABASE_DB_URL = $value
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue

Write-Host "[env] target: $($uri.Host):$port/$database user=$user password=present"
Write-Host "[env] project ref: $projectRef (matches expected)"
Write-Host '[env] DB_ENGINE=postgres; DATABASE_URL cleared; SUPABASE_DB_URL set for this process only.'
Write-Host '[env] after the command: Remove-Item Env:SUPABASE_DB_URL, Env:DB_ENGINE'
