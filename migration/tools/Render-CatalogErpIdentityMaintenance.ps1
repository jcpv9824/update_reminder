[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('qa','production')][string]$Environment,
  [Parameter(Mandatory)][ValidateSet('Status','Backfill','Rollback')][string]$Action,
  [ValidateRange(1,100)][int]$BatchSize=20,
  [string]$SqlDirectory=(Join-Path $PSScriptRoot '..\sql')
)

# Offline renderer only. The caller reviews the SQL and chooses when to run
# it on a dedicated, explicitly authorized owner session. No connections.
$ErrorActionPreference='Stop'
$Environment=$Environment.ToLowerInvariant()
$database=if ($Environment -eq 'qa') {'PortalSAGWeb-TEST'} else {'PortalSAGWeb'}
$manifest=[IO.File]::ReadAllLines((Join-Path $SqlDirectory 'MANIFEST.sha256'))
$source=@{}
$checksums=@{}
foreach ($name in @('065_catalog_erp_owner_publisher.sql','094_catalog_erp_identity_index.sql')) {
  $path=Join-Path $SqlDirectory $name
  $digest=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  if (@($manifest | Where-Object { $_ -ceq "$digest  $name" }).Count -ne 1) {
    throw "Unexpected SQL checksum for $name"
  }
  $source[$name.Substring(0,3)]=[IO.File]::ReadAllText($path).Replace("`r",'')
  $checksums[$name.Substring(0,3)]=$digest
}

$literal="N'((?:[^']|'')*)';"
$dispatch=[regex]::Match($source['065'],'EXEC sys\.sp_executesql '+$literal).Groups[1].Value.Replace("''","'")
$fragments=@{}
foreach ($field in @('helperSql','oldMatch','newMatch','oldSeal','newSeal')) {
  $value=[regex]::Match($source['094'],'DECLARE @'+$field+' nvarchar\(max\)='+$literal).Groups[1].Value.Replace("''","'")
  if (!$value) { throw "Missing reviewed SQL fragment $field" }
  $fragments[$field]=$value
}
foreach ($field in @('oldMatch','oldSeal')) {
  if ([regex]::Matches($dispatch,[regex]::Escape($fragments[$field])).Count -ne 1) { throw "Invalid ERP anchor $field" }
}
$patched=$dispatch.Replace($fragments.oldMatch,$fragments.newMatch).Replace($fragments.oldSeal,$fragments.newSeal)
$baselineHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::Unicode.GetBytes($dispatch)))
$patchedHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::Unicode.GetBytes($patched)))
$helperHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::Unicode.GetBytes($fragments.helperSql)))
if (!$source['094'].Contains("@baseline binary(32)=0x$baselineHash") -or !$source['094'].Contains("@patched binary(32)=0x$patchedHash")) {
  throw 'Unexpected ERP dispatch hashes'
}

$guard=@"
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
IF @@TRANCOUNT<>0 OR (@@OPTIONS & 2)<>0 OR CONVERT(varbinary(256),DB_NAME())<>CONVERT(varbinary(256),N'$database')
  OR CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<>15
  OR NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND compatibility_level=150
    AND collation_name=N'Modern_Spanish_CI_AS' AND is_read_only=0)
  OR ISNULL(IS_ROLEMEMBER(N'db_owner'),0)<>1 OR ISNULL(HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'CONTROL'),0)<>1
  OR NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='065' AND succeeded=1
    AND script_sha256=0x$($checksums['065']))
  OR NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='094' AND succeeded=1
    AND script_sha256=0x$($checksums['094']))
  THROW 59410,N'Unexpected ERP maintenance target or migration history.',1;
DECLARE @environment varchar(10)='$Environment',@lockResource nvarchar(255)=N'portal-sag:catalog-customer-publication:$Environment',
  @lockResult int,@previousTimeout int=@@LOCK_TIMEOUT,
  @baseline binary(32)=0x$baselineHash,@patched binary(32)=0x$patchedHash,
  @dispatch int=OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P'),
  @helper int=OBJECT_ID(N'settings.index_catalog_erp_sealed_revision',N'P');
IF @dispatch IS NULL OR @helper IS NULL
  OR NOT EXISTS(SELECT 1 FROM sys.sql_modules WHERE object_id=@dispatch
    AND execute_as_principal_id=DATABASE_PRINCIPAL_ID(N'portal_catalog_erp_owner_delegate'))
  OR NOT EXISTS(SELECT 1 FROM sys.sql_modules WHERE object_id=@helper AND execute_as_principal_id IS NULL)
  OR EXISTS(SELECT 1 FROM sys.database_permissions WHERE class=1 AND major_id IN (@dispatch,@helper))
  OR EXISTS(SELECT 1 FROM sys.crypt_properties WHERE class=1 AND major_id IN (@dispatch,@helper))
  THROW 59411,N'Unexpected ERP module permissions.',1;
DECLARE @definition nvarchar(max),@hash binary(32),@prefix nvarchar(40);
"@
$readHash=@'
SET @definition=REPLACE(OBJECT_DEFINITION(@dispatch),NCHAR(13),N'');
SET @prefix=NULL;
SELECT @prefix=prefix FROM (VALUES(N'CREATE   PROCEDURE '),(N'CREATE PROCEDURE '),
  (N'ALTER PROCEDURE '),(N'CREATE OR ALTER PROCEDURE ')) h(prefix)
WHERE LEFT(@definition,LEN(prefix)+1) COLLATE Latin1_General_100_BIN2=prefix;
IF @prefix IS NULL THROW 59411,N'Unexpected ERP dispatch header.',1;
SET @hash=HASHBYTES('SHA2_256',STUFF(@definition,1,LEN(@prefix)+1,N'CREATE OR ALTER PROCEDURE '));
IF @hash NOT IN (@baseline,@patched) THROW 59411,N'Unexpected ERP dispatch body.',1;
'@
$lock=@'
BEGIN TRANSACTION;
EXEC @lockResult=sys.sp_getapplock @Resource=@lockResource,@LockMode=N'Exclusive',
  @LockOwner=N'Transaction',@DbPrincipal=N'public',@LockTimeout=1000;
IF @lockResult<0 THROW 59412,N'ERP publisher busy. Retry the batch.',1;
'@
$pending=@'
FROM core.catalog_customer_source_revisions r
JOIN settings.catalog_source_bindings b ON b.catalog_source_key=r.catalog_source_key
WHERE r.source_role='erp-customers' AND r.sealed_at IS NOT NULL
  AND b.portal_environment COLLATE Latin1_General_100_BIN2=@environment COLLATE Latin1_General_100_BIN2
  AND DATALENGTH(b.portal_environment)=DATALENGTH(@environment)
  AND NOT EXISTS(SELECT 1 FROM core.catalog_erp_indexed_revisions x WHERE x.revision_key=r.revision_key)
'@
$body=switch ($Action) {
  'Backfill' {
    @"
IF @hash<>@patched THROW 59411,N'Backfill requires the indexed publisher.',1;
SET @definition=REPLACE(OBJECT_DEFINITION(@helper),NCHAR(13),N'');
SET @prefix=NULL;
SELECT @prefix=prefix FROM (VALUES(N'CREATE   PROCEDURE '),(N'CREATE PROCEDURE '),
  (N'ALTER PROCEDURE '),(N'CREATE OR ALTER PROCEDURE ')) h(prefix)
WHERE LEFT(@definition,LEN(prefix)+1) COLLATE Latin1_General_100_BIN2=prefix;
IF @prefix IS NULL OR HASHBYTES('SHA2_256',STUFF(@definition,1,LEN(@prefix)+1,N'CREATE OR ALTER PROCEDURE '))<>0x$helperHash
  THROW 59411,N'Unexpected ERP helper body.',1;
DECLARE @processed int=0,@revisionKey bigint;
WHILE @processed<$BatchSize
BEGIN
  -- Select a candidate outside the publication lock. The helper rechecks
  -- the seal and marker inside the transaction, so racing batches are safe.
  SET @revisionKey=NULL;
  SELECT TOP(1) @revisionKey=r.revision_key
  $pending
  ORDER BY r.revision_key DESC;
  IF @revisionKey IS NULL BREAK;
  $lock
  EXEC settings.index_catalog_erp_sealed_revision @revisionKey=@revisionKey;
  COMMIT TRANSACTION;
  SET @processed+=1;
END;
SELECT @processed AS processed_revisions;
"@
  }
  'Rollback' {
    $restore=$dispatch.Replace("'", "''")
    @"
$lock
$readHash
IF @hash=@patched
BEGIN
  EXEC sys.sp_executesql N'$restore';
  $readHash
  IF @hash<>@baseline THROW 59413,N'ERP rollback verification failed.',1;
END;
COMMIT TRANSACTION;
"@
  }
  'Status' { '' }
}
@"
$guard
SET LOCK_TIMEOUT 1000;
BEGIN TRY
  $readHash
  $body
  SELECT CASE WHEN @hash=@baseline THEN '065' ELSE '094' END AS publisher,
    COUNT_BIG(*) AS pending_revisions
  $pending;
  SET LOCK_TIMEOUT @previousTimeout;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  SET LOCK_TIMEOUT @previousTimeout;
  THROW;
END CATCH;
"@
