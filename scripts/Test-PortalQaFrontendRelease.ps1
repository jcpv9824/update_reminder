[CmdletBinding()]
param([string]$ArtifactDirectory = (Join-Path $env:LOCALAPPDATA 'PortalSAGWeb/qa-release/frontend-config-qa'))

$ErrorActionPreference = 'Stop'
$origin = 'https://kind-rock-0164ded0f.3.azurestaticapps.net'
$qaApi = 'https://erpupdsch4645-qa-api.azurewebsites.net/api'

function Get-EntryAsset([string]$html) {
    $match = [regex]::Match($html, 'src="(/assets/index-[a-zA-Z0-9_-]+\.js)"')
    if (!$match.Success) { throw 'No se encontró el bundle principal.' }
    return $match.Groups[1].Value
}

$expectedAsset = Get-EntryAsset (Get-Content -LiteralPath (Join-Path $ArtifactDirectory 'index.html') -Raw)
$artifact = Join-Path $ArtifactDirectory $expectedAsset.TrimStart('/')
$expectedSha = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash
$state = az staticwebapp environment show -g portal-sag-qa-rg -n erpupdsch4645-qa-web --environment-name default --query "{status:status,updated:lastUpdatedOn}" -o json --only-show-errors
if ($LASTEXITCODE) { throw 'No se pudo consultar el despliegue del frontend de QA.' }
$state = ConvertFrom-Json -InputObject ($state -join [Environment]::NewLine)

$client = [Net.Http.HttpClient]::new()
$client.Timeout = [TimeSpan]::FromSeconds(20)
$client.DefaultRequestHeaders.CacheControl = [Net.Http.Headers.CacheControlHeaderValue]::new()
$client.DefaultRequestHeaders.CacheControl.NoCache = $true
try {
    $activeAsset = Get-EntryAsset ($client.GetStringAsync("$origin/login").GetAwaiter().GetResult())
    $bytes = $client.GetByteArrayAsync("$origin$activeAsset").GetAwaiter().GetResult()
    $actualSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
    $bundle = [Text.Encoding]::UTF8.GetString($bytes)
    $qaTarget = $bundle.Contains($qaApi, [StringComparison]::Ordinal)
    $productionTarget = $bundle.Contains('https://erpupdsch4645-api.azurewebsites.net', [StringComparison]::Ordinal)
    $newMailUi = $bundle.Contains('correo corporativo autorizado', [StringComparison]::Ordinal)
    $matches = $activeAsset -ceq $expectedAsset -and $actualSha -ceq $expectedSha
    [pscustomobject]@{
        status = $state.status; updated = $state.updated; activeAsset = $activeAsset; expectedAsset = $expectedAsset
        expectedBytesMatch = $matches; qaApi = $qaTarget; productionApi = $productionTarget; newMailUi = $newMailUi
    } | ConvertTo-Json -Compress
    if ($state.status -eq 'Ready' -and $matches -and $qaTarget -and !$productionTarget -and $newMailUi) { exit 0 }
    exit 2
}
finally { $client.Dispose() }
