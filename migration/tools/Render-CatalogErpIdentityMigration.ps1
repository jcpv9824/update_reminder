[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('qa','production')][string]$Environment,
  [Parameter(Mandatory)][ValidateSet('Rehearse','Apply')][string]$Action,
  [string]$SqlDirectory=(Join-Path $PSScriptRoot '..\sql')
)

# Offline SQL renderer. Run rehearsal and verify the backup before apply.
$ErrorActionPreference='Stop'
$Environment=$Environment.ToLowerInvariant()
$database=if ($Environment -eq 'qa') {'PortalSAGWeb-TEST'} else {'PortalSAGWeb'}
$manifest=[IO.File]::ReadAllLines((Join-Path $SqlDirectory 'MANIFEST.sha256'))
$pins=[ordered]@{
  '065_catalog_erp_owner_publisher.sql'='aa7cc6206fa0b5a25f8a8ae4cd95acff6ae75588d8df7319ed41845b6b4783d5'
  '094_catalog_erp_identity_index.sql'='b08fd46a6c2cb6058f351dab872c045887af200c0675e798f5e584ebc8410913'
}
foreach ($name in $pins.Keys) {
  $digest=(Get-FileHash -LiteralPath (Join-Path $SqlDirectory $name) -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($digest -cne $pins[$name] -or @($manifest | Where-Object { $_ -ceq "$digest  $name" }).Count -ne 1) {
    throw "Unexpected migration hash: $name"
  }
}
$ddl=[IO.File]::ReadAllText((Join-Path $SqlDirectory '094_catalog_erp_identity_index.sql'))
$base=[IO.File]::ReadAllText((Join-Path $SqlDirectory '065_catalog_erp_owner_publisher.sql'))
$dispatch=[regex]::Match($base,"EXEC sys\.sp_executesql N'((?:[^']|'')*)';").Groups[1].Value.Replace("''","'")
$baseline=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::Unicode.GetBytes($dispatch)))
$patched=[regex]::Match($ddl,'@patched binary\(32\)=0x([0-9A-F]{64})').Groups[1].Value
if (!$patched -or !$ddl.Contains("@baseline binary(32)=0x$baseline")) { throw 'Unexpected dispatcher hashes.' }
$ddlLiteral=$ddl.Replace("'","''")
$restore=$dispatch.Replace("'","''")
$checkHash=@'
SET @definition=REPLACE(OBJECT_DEFINITION(@dispatch),NCHAR(13),N'');
SET @prefix=NULL;
SELECT @prefix=prefix FROM (VALUES(N'CREATE   PROCEDURE '),(N'CREATE PROCEDURE '),
  (N'ALTER PROCEDURE '),(N'CREATE OR ALTER PROCEDURE ')) h(prefix)
WHERE LEFT(@definition,LEN(prefix)+1) COLLATE Latin1_General_100_BIN2=prefix;
IF @prefix IS NULL THROW 59420,N'Unexpected ERP dispatch header.',1;
SET @installed=HASHBYTES('SHA2_256',STUFF(@definition,1,LEN(@prefix)+1,N'CREATE OR ALTER PROCEDURE '));
IF @installed<>@expected THROW 59420,N'Unexpected ERP dispatch hash.',1;
'@
$verify=@"
SET @expected=0x$patched;
$checkHash
IF @@TRANCOUNT<>1 OR OBJECT_ID(N'settings.index_catalog_erp_sealed_revision',N'P') IS NULL
  OR OBJECT_ID(N'core.catalog_erp_identity_index',N'U') IS NULL
  OR OBJECT_ID(N'core.catalog_erp_record_index',N'U') IS NULL
  OR OBJECT_ID(N'core.catalog_erp_indexed_revisions',N'U') IS NULL
  OR NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='094'
    AND script_name=N'094_catalog_erp_identity_index.sql' AND script_sha256=0x$($pins['094_catalog_erp_identity_index.sql']) AND succeeded=1)
  THROW 59421,N'Incomplete ERP migration.',1;
"@
$finish=if ($Action -eq 'Rehearse') {
  @"
  -- Exercise the approved 065 restoration and the 094 reapplication
  -- inside the same transaction, then revert everything including history.
  EXEC sys.sp_executesql N'$restore';
  SET @expected=0x$baseline;
  $checkHash
  EXEC sys.sp_executesql @ddl;
  $verify
  ROLLBACK TRANSACTION;
  SET @expected=0x$baseline;
  $checkHash
  IF @@TRANCOUNT<>0 OR EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='094')
    OR OBJECT_ID(N'settings.index_catalog_erp_sealed_revision') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_identity_index') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_record_index') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_indexed_revisions') IS NOT NULL
    THROW 59422,N'ERP rehearsal rollback verification failed.',1;
  SELECT '065' AS publisher,1 AS rollback_verified,0 AS migration_committed;
"@
} else {
  @'
  COMMIT TRANSACTION;
  SELECT '094' AS publisher,0 AS rollback_verified,1 AS migration_committed;
'@
}
@"
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
IF @@TRANCOUNT<>0 OR (@@OPTIONS & 2)<>0 OR CONVERT(varbinary(256),DB_NAME())<>CONVERT(varbinary(256),N'$database')
  OR ISNULL(HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'CONTROL'),0)<>1
  OR NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='065'
    AND script_name=N'065_catalog_erp_owner_publisher.sql' AND script_sha256=0x$($pins['065_catalog_erp_owner_publisher.sql']) AND succeeded=1)
  THROW 59423,N'Unexpected ERP migration target or history.',1;
DECLARE @dispatch int=OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P'),
  @definition nvarchar(max),@prefix nvarchar(40),@installed binary(32),@expected binary(32)=0x$baseline,
  @ddl nvarchar(max)=N'$ddlLiteral',@lockResult int,@started datetime2(3)=SYSUTCDATETIME(),
  @previousTimeout int=@@LOCK_TIMEOUT;
SET LOCK_TIMEOUT 1000;
BEGIN TRY
  BEGIN TRANSACTION;
  EXEC @lockResult=sys.sp_getapplock @Resource=N'portal-sag:catalog-customer-publication:$Environment',
    @LockMode=N'Exclusive',@LockOwner=N'Transaction',@DbPrincipal=N'public',@LockTimeout=1000;
  IF @lockResult<0 THROW 59424,N'ERP publication is busy.',1;
  IF EXISTS(SELECT 1 FROM migration.schema_migrations WITH(UPDLOCK,HOLDLOCK)
      WHERE migration_version='094' OR script_name=N'094_catalog_erp_identity_index.sql')
    OR OBJECT_ID(N'settings.index_catalog_erp_sealed_revision') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_identity_index') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_record_index') IS NOT NULL
    OR OBJECT_ID(N'core.catalog_erp_indexed_revisions') IS NOT NULL
    THROW 59425,N'Existing ERP migration state. Inspect before retrying.',1;
  $checkHash
  EXEC sys.sp_executesql @ddl;
  INSERT migration.schema_migrations(migration_version,script_name,script_sha256,duration_ms,succeeded)
    VALUES('094',N'094_catalog_erp_identity_index.sql',0x$($pins['094_catalog_erp_identity_index.sql']),
      DATEDIFF_BIG(millisecond,@started,SYSUTCDATETIME()),1);
  $verify
  $finish
  SET LOCK_TIMEOUT @previousTimeout;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  SET LOCK_TIMEOUT @previousTimeout;
  THROW;
END CATCH;
"@
