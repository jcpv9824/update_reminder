[CmdletBinding(DefaultParameterSetName = 'Check')]
param(
    [Parameter(ParameterSetName = 'Probe')][switch]$ProbeSql,
    [Parameter(ParameterSetName = 'Probe')][switch]$InventoryStorage,
    [Parameter(ParameterSetName = 'Start')][switch]$StartApi,
    [Parameter(ParameterSetName = 'Start')][ValidateRange(1024,65535)][int]$LocalApiPort = 7071,
    [Parameter(ParameterSetName = 'Probe')]
    [Parameter(ParameterSetName = 'Start')]
    [switch]$AllowSharedSqlLogin
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Read-PrivateProfile([string]$name, [string[]]$allowed) {
    $path = Join-Path $root $name
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "No existe el perfil privado $name."
    }
    $values = @{}
    $lineNumber = 0
    foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
        $lineNumber++
        if ($line -match '^\s*(#|$)') { continue }
        if ($line -cnotmatch '^([A-Z][A-Z0-9_]*)=(.*)$') {
            throw "Formato inválido en ${name}:$lineNumber. Usa CLAVE=valor."
        }
        $key = $Matches[1]
        if ($key -cnotin $allowed -or $values.ContainsKey($key)) {
            throw "Clave desconocida o repetida en ${name}:$lineNumber."
        }
        $values[$key] = $Matches[2]
    }
    return $values
}

$sqlKeys = @('PORTAL_SAG_ENVIRONMENT', 'SQL_DATABASE', 'SQL_SERVER_HOST', 'SQL_USERNAME', 'SQL_PASSWORD')
$storageKeys = @('OBJECT_STORAGE_PROVIDER', 'OBJECT_STORAGE_PREFIX', 'SEAWEEDFS_ENDPOINT', 'SEAWEEDFS_BUCKET',
    'SEAWEEDFS_ACCESS_KEY_ID', 'SEAWEEDFS_SECRET_ACCESS_KEY', 'SEAWEEDFS_FORCE_PATH_STYLE')
$qaStorageSourceKey = 'SEAWEEDFS_CREDENTIAL_SOURCE'
$sql = Read-PrivateProfile '.env.qa.sql' $sqlKeys

if ($sql.PORTAL_SAG_ENVIRONMENT -cne 'qa' -or $sql.SQL_DATABASE -cne 'PortalSAGWeb-TEST') {
    throw 'El perfil local solo permite qa y PortalSAGWeb-TEST.'
}
if (!$ProbeSql) {
    $storage = Read-PrivateProfile '.env.qa.storage' ($storageKeys + $qaStorageSourceKey)
    $mail = Read-PrivateProfile '.env.qa.mail' @('QA_EMAIL_EXTERNAL_TEST_ENABLED')
    if ($storage.OBJECT_STORAGE_PROVIDER -cne 'seaweedfs' -or $storage.OBJECT_STORAGE_PREFIX -cne 'PortalSAGWeb-TEST') {
        throw 'Almacenamiento QA: se requiere el prefijo compartido PortalSAGWeb-TEST.'
    }
    if ($mail.QA_EMAIL_EXTERNAL_TEST_ENABLED -cne 'false') {
        throw 'El perfil local no puede habilitar correo externo.'
    }
    Write-Output 'PASS: perfil QA explícito; prefijo local correcto; correo externo local desactivado.'
    if ($storage[$qaStorageSourceKey] -and $storage[$qaStorageSourceKey] -cne 'azure-qa-key-vault') {
        throw 'Fuente de credenciales SeaweedFS no reconocida.'
    }
    $fromQaVault = $storage[$qaStorageSourceKey] -ceq 'azure-qa-key-vault'
    if ($fromQaVault -and ($storage.SEAWEEDFS_ACCESS_KEY_ID -or $storage.SEAWEEDFS_SECRET_ACCESS_KEY)) {
        throw 'No mezcles credenciales locales con el Key Vault de QA.'
    }
    $missingStorage = if ($fromQaVault) { @() } else { @($storageKeys | Where-Object { [string]::IsNullOrWhiteSpace($storage[$_]) }) }
    if ($missingStorage.Count) { Write-Warning ('Almacenamiento sin completar: ' + ($missingStorage -join ', ')) }
}
$missingSql = @($sqlKeys | Where-Object { [string]::IsNullOrWhiteSpace($sql[$_]) })
if ($missingSql.Count) { throw ('Perfil SQL sin completar: ' + ($missingSql -join ', ')) }
if ($sql.SQL_SERVER_HOST -notmatch '^[^,\s/\\]+,(\d{1,5})$' -or [int]$Matches[1] -lt 1 -or [int]$Matches[1] -gt 65535) {
    throw 'SQL_SERVER_HOST debe contener host,puerto con un puerto TCP de 1 a 65535.'
}
if ($InventoryStorage -and !$ProbeSql) { throw 'Usa -ProbeSql con -InventoryStorage.' }
if (!$ProbeSql -and !$StartApi) { return }
if ($StartApi) {
    if ($missingStorage.Count) { throw 'Completa el perfil privado de almacenamiento antes de iniciar el API.' }
    if (Test-Path -LiteralPath (Join-Path $root 'api/local.settings.json')) {
        throw 'Existe api/local.settings.json. Este lanzador no mezcla ese archivo con los perfiles QA.'
    }
    if (!(Get-Command func -ErrorAction SilentlyContinue)) { throw 'Instala Azure Functions Core Tools primero.' }
}

function Get-QaStorageRuntimeSettings {
    $appSettings = az functionapp config appsettings list --resource-group portal-sag-qa-rg --name erpupdsch4645-qa-api --query "[?name=='PORTAL_SAG_ENVIRONMENT' || name=='SQL_DATABASE' || name=='OBJECT_STORAGE_PROVIDER' || name=='OBJECT_STORAGE_PREFIX' || name=='SEAWEEDFS_ENDPOINT' || name=='SEAWEEDFS_BUCKET' || name=='SEAWEEDFS_REGION' || name=='SEAWEEDFS_FORCE_PATH_STYLE']" -o json --only-show-errors
    if ($LASTEXITCODE) { throw 'No se pudo leer el contrato de almacenamiento de Azure QA. Inicia sesión con az login.' }
    $settings = @{}
    (ConvertFrom-Json -InputObject ($appSettings -join [Environment]::NewLine)) | ForEach-Object { $settings[$_.name] = $_.value }
    if ($settings.PORTAL_SAG_ENVIRONMENT -cne 'qa' -or $settings.SQL_DATABASE -cne 'PortalSAGWeb-TEST' -or
            $settings.OBJECT_STORAGE_PROVIDER -cne 'seaweedfs' -or $settings.OBJECT_STORAGE_PREFIX -cne 'PortalSAGWeb-TEST' -or
            $settings.SEAWEEDFS_ENDPOINT -cne 'https://storcube.sagweb.co:8333' -or
            $settings.SEAWEEDFS_BUCKET -notmatch '^[a-z0-9][a-z0-9.-]+[a-z0-9]$' -or $settings.SEAWEEDFS_FORCE_PATH_STYLE -cne 'true') {
        throw 'Azure QA no coincide con el destino SeaweedFS autorizado.'
    }
    foreach ($key in @('SEAWEEDFS_ENDPOINT','SEAWEEDFS_BUCKET','SEAWEEDFS_FORCE_PATH_STYLE')) {
        if ($storage[$key] -and $storage[$key] -cne $settings[$key]) {
            throw 'El perfil local contradice la configuración de SeaweedFS en Azure QA.'
        }
        $storage[$key] = $settings[$key]
    }
    foreach ($entry in @(@('SEAWEEDFS_ACCESS_KEY_ID','portal-sag-qa-seaweedfs-access-key'), @('SEAWEEDFS_SECRET_ACCESS_KEY','portal-sag-qa-seaweedfs-secret-key'))) {
        $secretValue = az keyvault secret show --vault-name erpupdsch4645-qa-kv --name $entry[1] --query value -o tsv --only-show-errors
        if ($LASTEXITCODE -or !$secretValue -or $secretValue -is [array]) { throw 'No se pudo resolver una credencial del Key Vault de QA.' }
        $storage[$entry[0]] = $secretValue
    }
    return $settings.SEAWEEDFS_REGION
}

# Only boot the SQL client, not Azure Functions or any background job.
$modulePath = Join-Path $root 'api/dist/src/lib/sql.js'
if (!(Test-Path -LiteralPath $modulePath -PathType Leaf)) { throw 'Compila el API antes de usar -ProbeSql.' }
$probe = @'
(async () => {
  const sql = require(process.argv[2]);
  try {
    await sql.assertSqlRuntimeReady();
    console.log("PASS: conexión TLS y contrato de PortalSAGWeb-TEST verificados.");
    const pool = await sql.getSqlPool();
    const { recordset } = await pool.request()
      .query("SELECT HAS_DBACCESS(N'PortalSAGWeb') AS production_access");
    const access = recordset[0]?.production_access;
    if (access === 1 && process.argv[3] === "--allow-shared-login") {
      console.warn("QA verificado con la excepción autorizada: el login también tiene acceso a producción; el destino efectivo sigue siendo QA.");
    } else if (access !== 0) {
      console.error(access === 1
        ? "FAIL: SQL Server confirma que esta cuenta tiene acceso a PortalSAGWeb."
        : "FAIL: SQL Server no devolvió un resultado concluyente sobre el acceso a PortalSAGWeb.");
      process.exitCode = 2;
    } else {
      console.log("PASS: SQL QA verificado; el login no tiene acceso a PortalSAGWeb en este servidor.");
    }
    if (!process.exitCode && process.argv.includes("--inventory-storage")) {
      const catalog = await pool.request().query(`
        SELECT s.name AS schema_name,t.name AS table_name,c.name AS column_name
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
        JOIN sys.columns c ON c.object_id=t.object_id
        WHERE c.name IN ('storage_provider','upload_storage_provider')
        AND s.name NOT IN ('migration','staging')
        ORDER BY s.name,t.name,c.name;`);
      const q = (id) => "[" + id.replaceAll("]", "]]") + "]";
      for (const {schema_name,table_name,column_name} of catalog.recordset) {
        const column=q(column_name), table=q(schema_name)+"."+q(table_name);
        const {recordset} = await pool.request().query(`
          SELECT COUNT_BIG(*) AS all_rows,
            COUNT_BIG(CASE WHEN ${column}='azure_blob' THEN 1 END) AS blob,
            COUNT_BIG(CASE WHEN ${column}='s3' THEN 1 END) AS seaweed_or_s3,
            COUNT_BIG(CASE WHEN ${column} IS NOT NULL AND ${column} NOT IN ('azure_blob','s3') THEN 1 END) AS other
          FROM ${table};`);
        console.log(JSON.stringify({ table: schema_name+"."+table_name, ...recordset[0] }));
      }
      const counts = await pool.request().query(`
        SELECT COUNT_BIG(CASE WHEN storage_provider='azure_blob' AND storage_container='checklists-qa' THEN 1 END) AS configured_blob_container,
          COUNT_BIG(CASE WHEN storage_provider='azure_blob' AND (storage_container<>'checklists-qa' OR storage_container IS NULL) THEN 1 END) AS different_blob_container,
          COUNT_BIG(CASE WHEN storage_provider='s3' AND object_key COLLATE Latin1_General_100_BIN2 LIKE N'PortalSAGWeb-TEST/%' THEN 1 END) AS qa_s3_prefix,
          COUNT_BIG(CASE WHEN storage_provider='s3' AND (object_key IS NULL OR object_key COLLATE Latin1_General_100_BIN2 NOT LIKE N'PortalSAGWeb-TEST/%') THEN 1 END) AS other_s3_prefix
        FROM content.files;
        SELECT COUNT_BIG(CASE WHEN storage_provider='azure_blob' AND status='saved' AND deleted_at IS NULL THEN 1 END) AS visible_blob,
          COUNT_BIG(CASE WHEN storage_provider='azure_blob' AND storage_deleted_at IS NULL THEN 1 END) AS not_marked_physically_deleted
        FROM implementation.implementation_checklist_evidence;`);
      console.log(JSON.stringify({ content: counts.recordsets[0][0], checklist: counts.recordsets[1][0] }));
      const knownCopies = await pool.request().query(`
        SELECT COUNT_BIG(*) AS blob_file_rows_with_qa_s3_hash FROM content.files b
        WHERE b.storage_provider='azure_blob' AND EXISTS (
          SELECT 1 FROM content.files s WHERE s.storage_provider='s3'
          AND s.object_key COLLATE Latin1_General_100_BIN2 LIKE N'PortalSAGWeb-TEST/%'
          AND s.byte_count=b.byte_count AND s.content_sha256=b.content_sha256
        );
        SELECT COUNT_BIG(*) AS blob_evidence_with_qa_s3_hash
        FROM implementation.implementation_checklist_evidence b
        WHERE b.storage_provider='azure_blob' AND EXISTS (
          SELECT 1 FROM implementation.implementation_checklist_evidence s WHERE s.storage_provider='s3'
          AND s.storage_deleted_at IS NULL AND s.size_bytes=b.size_bytes AND s.storage_sha256=b.storage_sha256
        );`);
      console.log(JSON.stringify({ registeredCopiesByHash: { ...knownCopies.recordsets[0][0], ...knownCopies.recordsets[1][0] } }));
      const savedSeaweedProfile = await pool.request().query(`
        SELECT COUNT_BIG(*) AS profiles, COUNT_BIG(CASE WHEN active=1 THEN 1 END) AS active_profiles,
          COUNT_BIG(CASE WHEN credentials_configured=1
            AND access_key_secret_name=N'portal-sag-qa-seaweedfs-access-key'
            AND secret_key_secret_name=N'portal-sag-qa-seaweedfs-secret-key' THEN 1 END) AS qa_secret_references
        FROM settings.object_storage_connections WHERE provider='seaweedfs';`);
      console.log(JSON.stringify({ savedSeaweedProfile: savedSeaweedProfile.recordset[0] }));
      const fks = await pool.request().query(`
        SELECT s.name schema_name,t.name table_name,c.name column_name
        FROM sys.foreign_keys fk JOIN sys.foreign_key_columns m ON m.constraint_object_id=fk.object_id
        JOIN sys.tables t ON t.object_id=fk.parent_object_id JOIN sys.schemas s ON s.schema_id=t.schema_id
        JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=m.parent_column_id
        JOIN sys.columns r ON r.object_id=m.referenced_object_id AND r.column_id=m.referenced_column_id
        WHERE fk.referenced_object_id=OBJECT_ID(N'content.files') AND r.name=N'file_key'
        AND NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns m2 WHERE m2.constraint_object_id=fk.object_id AND m2.constraint_column_id>1)
        ORDER BY s.name,t.name,c.name;`);
      for (const {schema_name,table_name,column_name} of fks.recordset) {
        const table=q(schema_name)+"."+q(table_name), column=q(column_name);
        const {recordset} = await pool.request().query(`
          SELECT COUNT_BIG(*) AS blob_links, COUNT_BIG(DISTINCT f.file_key) AS distinct_blob_file_rows
          FROM ${table} r INNER JOIN content.files f ON f.file_key=r.${column}
          WHERE f.storage_provider='azure_blob';`);
        if (Number(recordset[0].blob_links)) console.log(JSON.stringify({ linkedFrom: schema_name+"."+table_name+"."+column_name, ...recordset[0] }));
      }
    }
  } catch {
    console.error("FAIL: no se pudo conectar a QA o verificar su contrato SQL.");
    process.exitCode = 1;
  } finally {
    await sql.closeSqlPool().catch(() => {});
  }
})().catch(() => { console.error("FAIL: verificador SQL indisponible."); process.exitCode = 1; });
'@
$saved = @{}
function Set-ScopedSetting([string]$key, [AllowNull()][AllowEmptyString()][string]$value) {
    if (!$saved.ContainsKey($key)) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
    [Environment]::SetEnvironmentVariable($key, $value, 'Process')
}
try {
    foreach ($key in $sqlKeys) { Set-ScopedSetting $key $sql[$key] }
    Set-ScopedSetting 'SQL_SERVER_PORT' $null
    $probeArguments = @('-', $modulePath)
    if ($AllowSharedSqlLogin) { $probeArguments += '--allow-shared-login' }
    if ($InventoryStorage) { $probeArguments += '--inventory-storage' }
    $probe | & node @probeArguments
    if ($LASTEXITCODE -ne 0) { throw 'La comprobación de acceso SQL QA no dio PASS.' }
    if ($StartApi) {
        $region = if ($fromQaVault) { Get-QaStorageRuntimeSettings }
        Set-ScopedSetting 'SEAWEEDFS_REGION' $region
        foreach ($key in $storageKeys) { Set-ScopedSetting $key $storage[$key] }
        foreach ($key in @('QA_EMAIL_TEST_RECIPIENT', 'SMTP_PASSWORD', 'SENDGRID_API_KEY', 'KEY_VAULT_URL',
                'AZURE_BLOB_STORAGE_ACCOUNT_URL', 'AZURE_BLOB_STORAGE_CONTAINER', 'SETUP_SECRET', 'OPENAI_API_KEY',
                'RATE_LIMIT_HASH_SECRET', 'AzureWebJobsStorage__accountName', 'AzureWebJobsStorage__blobServiceUri',
                'AzureWebJobsStorage__queueServiceUri', 'AzureWebJobsStorage__tableServiceUri')) {
            Set-ScopedSetting $key $null
        }
        Set-ScopedSetting 'QA_EMAIL_EXTERNAL_TEST_ENABLED' 'false'
        Set-ScopedSetting 'DATA_BACKEND' 'sql'
        Set-ScopedSetting 'SQL_SECURITY_RUNTIME_ENABLED' 'true'
        Set-ScopedSetting 'AzureWebJobsStorage' 'UseDevelopmentStorage=true'
        Set-ScopedSetting 'FUNCTIONS_WORKER_RUNTIME' 'node'
        Set-ScopedSetting 'FRONTEND_BASE_URL' 'http://127.0.0.1:5173'
        Set-ScopedSetting 'DEV_AUTH_ENABLED' 'false'
        $jwt = New-Object byte[] 48
        $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($jwt) } finally { $random.Dispose() }
        Set-ScopedSetting 'JWT_SECRET' ([Convert]::ToBase64String($jwt))
        foreach ($timer in @('checklistEvidenceSweep', 'generateDailyUpdateTasks', 'processCatalogRefresh',
                'processEmailOutbox', 'sendAdministrativeReminders', 'sendBlockedReminders',
                'sendOverdueAlerts', 'sendScheduledReminders')) {
            Set-ScopedSetting "AzureWebJobs.$timer.Disabled" 'true'
        }
        Push-Location (Join-Path $root 'api')
        try {
            & func start --port $LocalApiPort
            if ($LASTEXITCODE -ne 0) { throw 'El API local terminó con error.' }
        }
        finally { Pop-Location }
    }
}
finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
}
