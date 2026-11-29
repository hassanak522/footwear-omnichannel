param(
    [Parameter(Mandatory=$true)]
    [string]$Destination
)

$ErrorActionPreference = "Stop"

$DumpCommand = Get-Command pg_dump -ErrorAction Stop
$RestoreCommand = Get-Command pg_restore -ErrorAction Stop

$Destination = [IO.Path]::GetFullPath($Destination)

$RepoRoot = [IO.Path]::GetFullPath(
    (Join-Path $PSScriptRoot "..\..")
)

if (
    $Destination.Equals(
        $RepoRoot,
        [StringComparison]::OrdinalIgnoreCase
    ) -or
    $Destination.StartsWith(
        $RepoRoot.TrimEnd('\') + '\',
        [StringComparison]::OrdinalIgnoreCase
    )
) {
    throw "Backup destination must be outside the Git repository."
}

if (-not (Test-Path -LiteralPath $Destination)) {
    New-Item -ItemType Directory `
        -Path $Destination -Force | Out-Null
}

$Original = @{}

$Names = @(
    "PGHOST",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSWORD",
    "PGSSLMODE",
    "PGCONNECT_TIMEOUT",
    "PGSERVICE",
    "PGSERVICEFILE",
    "PGOPTIONS"
)

foreach ($Name in $Names) {
    $Original[$Name] = [Environment]::
        GetEnvironmentVariable($Name,"Process")
}

$SecureUrl = Read-Host `
    "Railway PostgreSQL DATABASE_PUBLIC_URL" `
    -AsSecureString

$Pointer = [Runtime.InteropServices.Marshal]::
    SecureStringToBSTR($SecureUrl)

try {
    $Url = [Runtime.InteropServices.Marshal]::
        PtrToStringBSTR($Pointer)
}
finally {
    [Runtime.InteropServices.Marshal]::
        ZeroFreeBSTR($Pointer)
}

$Partial = $null

try {
    $Uri = [Uri]$Url

    if ($Uri.Scheme -notin @("postgresql","postgres")) {
        throw "Invalid PostgreSQL URL."
    }

    if ($Uri.Host -match '\.internal$') {
        throw "Use the Railway public connection URL."
    }

    $Credentials = $Uri.UserInfo.Split(":",2)

    if ($Credentials.Count -ne 2) {
        throw "Database credentials are missing."
    }

    $Database = [Uri]::UnescapeDataString(
        $Uri.AbsolutePath.TrimStart("/")
    )

    if ($Database -ne "railway") {
        throw "Unexpected database name."
    }

    $Port = $Uri.Port

    if ($Port -lt 1) {
        $Port = 5432
    }

    Write-Host "Host: $($Uri.Host)"
    Write-Host "Port: $Port"
    Write-Host "Database: $Database"

    $Confirm = Read-Host `
        "Confirm against Railway dashboard. Type BACKUP"

    if ($Confirm -cne "BACKUP") {
        throw "Backup cancelled."
    }

    $env:PGHOST = $Uri.Host
    $env:PGPORT = [string]$Port
    $env:PGDATABASE = $Database

    $env:PGUSER = [Uri]::UnescapeDataString(
        $Credentials[0]
    )

    $env:PGPASSWORD = [Uri]::UnescapeDataString(
        $Credentials[1]
    )

    $env:PGSSLMODE = "require"
    $env:PGCONNECT_TIMEOUT = "60"

    Remove-Item Env:PGSERVICE `
        -ErrorAction SilentlyContinue

    Remove-Item Env:PGSERVICEFILE `
        -ErrorAction SilentlyContinue

    Remove-Item Env:PGOPTIONS `
        -ErrorAction SilentlyContinue

    $Stamp = [DateTime]::UtcNow.ToString(
        "yyyyMMdd_HHmmss"
    )

    $File = Join-Path $Destination `
        "RoyalStep_Railway_$Stamp.dump"

    $Partial = "$File.partial"

    if (
        (Test-Path -LiteralPath $File) -or
        (Test-Path -LiteralPath $Partial)
    ) {
        throw "Backup filename already exists."
    }

    & $DumpCommand.Source `
        --format=custom `
        --no-owner `
        --no-privileges `
        --no-password `
        --file="$Partial"

    if ($LASTEXITCODE -ne 0) {
        throw "PostgreSQL backup failed."
    }

    & $RestoreCommand.Source --list "$Partial" |
        Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Backup archive listing failed."
    }

    Move-Item -LiteralPath $Partial `
        -Destination $File

    $Hash = Get-FileHash `
        -LiteralPath $File `
        -Algorithm SHA256

    "$($Hash.Hash)  $([IO.Path]::GetFileName($File))" |
        Set-Content -LiteralPath "$File.sha256" `
        -Encoding ASCII

    Write-Host "`n=== DATABASE BACKUP CREATED ===" `
        -ForegroundColor Green

    Write-Host "Backup: $File"
    Write-Host "SHA256: $($Hash.Hash)"
    Write-Host "Archive listing: PASSED"
    Write-Host "Recovery restore: NOT PERFORMED"
}
finally {
    foreach ($Name in $Names) {
        [Environment]::SetEnvironmentVariable(
            $Name,
            $Original[$Name],
            "Process"
        )
    }

    if (
        $Partial -and
        (Test-Path -LiteralPath $Partial)
    ) {
        Remove-Item -LiteralPath $Partial -Force
    }

    Remove-Variable Url,SecureUrl,Credentials,Uri `
        -ErrorAction SilentlyContinue

    Write-Host "Original PostgreSQL environment restored."
}