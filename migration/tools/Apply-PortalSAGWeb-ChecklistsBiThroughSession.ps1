[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('qa','production')][string]$Environment,
  [string]$SessionDirectory,
  [switch]$AuthorizeProduction,
  [switch]$Rehearse,
  [switch]$RenderRehearsalSql,
  [string]$SqlDirectory
)

$ErrorActionPreference='Stop'
$Environment=$Environment.ToLowerInvariant()
if(($Environment -ceq 'production' -and (-not $AuthorizeProduction -or $Rehearse -or $RenderRehearsalSql)) -or
  ($Environment -ceq 'qa' -and ($AuthorizeProduction -or -not $Rehearse))){
  throw 'Use -Environment qa -Rehearse, or separately authorized -Environment production -AuthorizeProduction.'
}
if($RenderRehearsalSql -and $PSBoundParameters.ContainsKey('SessionDirectory')){
  throw '-RenderRehearsalSql generates local T-SQL only and does not accept a SQL session.'
}
if($PSBoundParameters.ContainsKey('SqlDirectory') -and -not $RenderRehearsalSql){
  throw '-SqlDirectory is available only for static validation, never live execution.'
}

if([string]::IsNullOrWhiteSpace($SqlDirectory)){$SqlDirectory=Join-Path $PSScriptRoot '../sql'}
$SqlDirectory=(Resolve-Path -LiteralPath $SqlDirectory).Path
$manifestRows=@(Get-Content -LiteralPath (Join-Path $sqlDirectory 'MANIFEST.sha256'))
$reviewed=[ordered]@{
  '085'=@('085_checklists.sql','39e66d7d0aa3483e23e57b799c7c10a07921a5876a7fe30972adc071e5689d62')
  '088'=@('088_checklist_template_environment.sql','8f84f94d7f31bdba1ab9f4f0405d51f091ab2e3526301973097fa96acf836a4c')
  '089'=@('089_checklist_optional_environment.sql','efeb284ecf1c67036086a9df8afe1eb7440813647bda5e7f9ffc672335158e08')
  '092'=@('092_bi_dashboard_types.sql','66bd06676e7f748032e9e3623c69967257ba1e5417c33ddcbf00b28778ff2ae2')
  '093'=@('093_bi_dashboard_types.sql','e784ba077af8d9e70945aeca8f81cea58c7381242661cd0624abdea213ce7997')
}
$sqlLiterals=@{}
foreach($version in $reviewed.Keys){
  # 092 is a QA history pin only. This release neither includes nor executes it.
  if($version -eq '092'){continue}
  $name,$hash=$reviewed[$version]
  $rows=@($manifestRows | Where-Object {$_ -match "^\S+\s+${version}_.+\.sql\s*$"})
  $bytes=[IO.File]::ReadAllBytes((Join-Path $sqlDirectory $name))
  $actual=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
  if($rows.Count -ne 1 -or $rows[0] -cne "$hash  $name" -or $actual -cne $hash -or $bytes -contains 13){
    throw "Release migration $version checksum, pin, or LF verification failed. Nothing was written."
  }
  $sqlLiterals[$version]=[Text.Encoding]::UTF8.GetString($bytes).Replace("'","''")
}

$expectedDatabase=if($Environment -ceq 'qa'){'PortalSAGWeb-TEST'}else{'PortalSAGWeb'}
$modeBit=if($Rehearse){1}else{0}
$historyRows=($reviewed.GetEnumerator() | ForEach-Object {"('$($_.Key)',N'$($_.Value[0])',0x$($_.Value[1]))"}) -join ','
$guard=@"
IF CONVERT(varbinary(256),DB_NAME())<>CONVERT(varbinary(256),N'$expectedDatabase')
  OR CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<>15
  OR NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND compatibility_level=150)
  THROW 53940,N'Checklists and BI release reached an unexpected SQL database or engine.',1;
IF OBJECT_ID(N'migration.schema_migrations',N'U') IS NULL
  THROW 53941,N'The Portal migration history was not found.',1;
DECLARE @reviewed TABLE(version varchar(40) PRIMARY KEY,script_name nvarchar(260) NOT NULL,sha binary(32) NOT NULL);
INSERT @reviewed(version,script_name,sha) VALUES $historyRows;
IF EXISTS(SELECT 1 FROM migration.schema_migrations h WITH(HOLDLOCK)
 JOIN @reviewed r ON h.migration_version=r.version OR h.script_name=r.script_name
 WHERE h.migration_version<>r.version OR h.script_name<>r.script_name OR h.script_sha256<>r.sha OR h.succeeded<>1)
  THROW 53942,N'An installed migration conflicts with the reviewed release history.',1;
IF NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='085')
  THROW 53943,N'The exact Checklists 085 prerequisite is not applied.',1;
DECLARE @had088 bit=IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='088'),1,0),
 @had089 bit=IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='089'),1,0),
 @had092 bit=IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='092'),1,0),
 @had093 bit=IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='093'),1,0),
 @biExisted bit=IIF(OBJECT_ID(N'implementation.bi_dashboard_types',N'U') IS NULL,0,1);
IF (@had089=1 AND @had088=0) OR (@had092=1 AND @had088=0)
 OR ($modeBit=0 AND @had092=1) OR ($modeBit=1 AND @had093=1)
 OR ((@had092=1 OR @had093=1) AND @biExisted=0)
 OR (@had092=0 AND @had093=0 AND @biExisted=1)
  THROW 53944,N'Inconsistent Checklists/BI migration state; inspect without writes.',1;
IF @had088=0 AND (
 COL_LENGTH(N'implementation.checklist_templates',N'default_environment') IS NOT NULL
 OR COL_LENGTH(N'implementation.checklist_templates',N'ask_environment_on_create') IS NOT NULL
 OR COL_LENGTH(N'implementation.checklist_templates',N'environment_review_required') IS NOT NULL
 OR OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v2',N'C') IS NOT NULL
 OR OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v3',N'C') IS NOT NULL)
  THROW 53945,N'Untracked Checklists environment metadata found; inspect without writes.',1;
IF @had089=0 AND (
 OBJECT_ID(N'implementation.CK_checklist_templates_environment_mode',N'C') IS NOT NULL
 OR OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v3',N'C') IS NOT NULL)
  THROW 53945,N'Untracked Checklists optional-environment metadata found; inspect without writes.',1;
"@
$postCheck=@'
IF NOT EXISTS(SELECT 1 FROM sys.columns
 WHERE object_id=OBJECT_ID(N'implementation.checklist_templates') AND name=N'default_environment'
   AND is_nullable=1 AND max_length=12 AND collation_name=N'Latin1_General_100_BIN2')
 OR 2<>(SELECT COUNT(*) FROM sys.check_constraints WHERE is_disabled=0 AND is_not_trusted=0 AND
  ((parent_object_id=OBJECT_ID(N'implementation.checklist_templates') AND name=N'CK_checklist_templates_environment_mode')
   OR (parent_object_id=OBJECT_ID(N'implementation.implementation_checklists') AND name=N'CK_implementation_checklists_environment_v3')))
 OR NOT EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'implementation.implementation_checklists')
  AND name=N'FK_implementation_checklists_version' AND is_disabled=0 AND is_not_trusted=0)
 OR NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'implementation.implementation_checklists')
  AND name=N'UX_implementation_checklists_active_progress' AND is_unique=1 AND is_disabled=0)
  THROW 53955,N'Checklists optional environment schema or historical invariants are missing.',1;
DECLARE @tableId int=OBJECT_ID(N'implementation.bi_dashboard_types',N'U');
IF 3<>(SELECT COUNT(*) FROM sys.key_constraints WHERE parent_object_id=@tableId
    AND ((type='PK' AND name='PK_bi_dashboard_types') OR
      (type='UQ' AND name IN ('UX_bi_dashboard_types_json','UX_bi_dashboard_types_menu'))))
  THROW 53946,N'BI primary or unique constraints are missing.',1;
IF 4<>(SELECT COUNT(*) FROM sys.database_permissions
 WHERE class=1 AND major_id=@tableId AND minor_id=0 AND grantee_principal_id=DATABASE_PRINCIPAL_ID(N'portal_runtime')
  AND ((permission_name IN (N'SELECT',N'INSERT',N'UPDATE') AND state='G') OR (permission_name=N'DELETE' AND state='D')))
  THROW 53947,N'BI runtime grants did not match the release scope.',1;
IF 3<>(SELECT COUNT(*) FROM security.permissions p
 JOIN security.role_permissions rp ON rp.permission_key=p.permission_key AND rp.role_id=N'super_admin'
 WHERE p.active=1 AND p.permission_key IN (N'implementation.bi_dashboards.view',N'implementation.bi_dashboards.apply',N'configuration.bi_dashboard_types.view'))
  THROW 53948,N'The three active BI permissions were not assigned to super_admin.',1;
IF @checkInitialTypes=1 AND ((SELECT COUNT(*) FROM implementation.bi_dashboard_types)<>4 OR EXISTS(
 SELECT expected.name,expected.json_type,expected.menu_code,expected.sort_order
 FROM (VALUES (N'BI Contable',N'Contable','INF21',1),(N'BI Comercial',N'Comercial','INF25',2),
              (N'BI Citas',N'Citas','INF26',3),(N'BI Inventarios',N'Inventario','INF29',4)) AS expected(name,json_type,menu_code,sort_order)
 EXCEPT SELECT name,json_type,menu_code,sort_order FROM implementation.bi_dashboard_types WHERE active=1))
  THROW 53949,N'The four active initial BI types did not match.',1;
'@
$postCheckLiteral=$postCheck.Replace("'","''")
$planned='088','089','093'
$applyFragments=foreach($version in $planned){
  $name,$hash=$reviewed[$version]
  $sqlLiteral=$sqlLiterals[$version]
  @"
  IF NOT EXISTS(SELECT 1 FROM migration.schema_migrations WITH(UPDLOCK,HOLDLOCK) WHERE migration_version='$version')
  BEGIN
    EXEC sys.sp_executesql N'$sqlLiteral';
    INSERT migration.schema_migrations(migration_version,script_name,script_sha256,duration_ms,succeeded)
      VALUES ('$version',N'$name',0x$hash,DATEDIFF(millisecond,@started,SYSUTCDATETIME()),1);
  END
"@
}
$endTransaction=if($Rehearse){'ROLLBACK TRANSACTION;'}else{'COMMIT TRANSACTION;'}
$applyBatch=@"
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF @@TRANCOUNT<>0 THROW 53950,N'Release requires a dedicated SQL transaction.',1;
BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @lock int,@started datetime2(3)=SYSUTCDATETIME();
  EXEC @lock=sys.sp_getapplock @Resource=N'PortalSAGWeb:migration:checklists-bi-088-089-093',
    @LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=30000;
  IF @lock<0 THROW 53951,N'Could not acquire the combined release lock.',1;
  $guard
  $($applyFragments -join "`n")
  DECLARE @checkInitialTypes bit=IIF(@biExisted=0,1,0);
  EXEC sys.sp_executesql N'$postCheckLiteral',N'@checkInitialTypes bit',@checkInitialTypes=@checkInitialTypes;
  IF @@TRANCOUNT<>1 THROW 53952,N'Release lost its transaction boundary.',1;
  $endTransaction
  IF $modeBit=1 AND (
    @had088<>IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='088'),1,0)
    OR @had089<>IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='089'),1,0)
    OR @had092<>IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='092'),1,0)
    OR @had093<>IIF(EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='093'),1,0)
    OR @biExisted<>IIF(OBJECT_ID(N'implementation.bi_dashboard_types',N'U') IS NULL,0,1))
    THROW 53953,N'Release rehearsal did not restore original migration state.',1;
  SELECT CONVERT(bit,1) AS checklists_bi_release_passed,@checkInitialTypes AS initial_seed_verified;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
"@
if($RenderRehearsalSql){ Write-Output $applyBatch; return }

if([string]::IsNullOrWhiteSpace($SessionDirectory)){throw 'An explicit SQL session directory is required.'}
$descriptor=Get-Content -Raw -LiteralPath (Join-Path $SessionDirectory 'active.json') | ConvertFrom-Json
if($descriptor.environment -cne $Environment -or $descriptor.database -cne $expectedDatabase -or
   $descriptor.accessLevel -cne 'full-control' -or $descriptor.fullControl -ne $true -or
   $descriptor.sessionAuthorized -ne $true -or $descriptor.approvalMode -cne 'session'){
  throw 'The explicit SQL session does not authorize the requested release target.'
}
$clientPath=Join-Path $PSScriptRoot '../connect-sql-server/Invoke-PortalSAGWeb-EphemeralRequest.ps1'
function Invoke-ReleaseCheck([string]$Sql,[string]$Mode){
  $reply=(& $clientPath -Sql $Sql -Mode $Mode -SessionDirectory $SessionDirectory -TimeoutSeconds 120 -MaxRows 2) | ConvertFrom-Json -Depth 12
  if($reply.success -ne $true -or @($reply.resultSets).Count -ne 1 -or
     @($reply.resultSets[0].rows).Count -ne 1 -or $reply.resultSets[0].truncated -eq $true){
    throw 'The SQL release executor did not return a valid single-row acknowledgement.'
  }
  return $reply.resultSets[0].rows[0]
}
$before=Invoke-ReleaseCheck ("SET NOCOUNT ON;`n"+$guard+"`nSELECT @had088 AS checklist088,@had089 AS checklist089,@had093 AS bi093;") 'read'
if($Environment -ceq 'production' -and (-not $before.checklist088 -or -not $before.checklist089 -or -not $before.bi093)){
  & (Join-Path $PSScriptRoot 'Assert-PortalSAGWeb-RecentProductionBackup.ps1') -SessionDirectory $SessionDirectory -MaximumBackupAgeHours 2
}
if($Rehearse -or -not $before.checklist088 -or -not $before.checklist089 -or -not $before.bi093){
  $result=Invoke-ReleaseCheck $applyBatch 'write'
  if($result.checklists_bi_release_passed -ne $true){throw 'Checklists and BI SQL did not acknowledge success.'}
}else{
  $result=@{initial_seed_verified=$false}
}
if($Rehearse){ Write-Output "PASS rehearsal 088/089/093 in PortalSAGWeb-TEST; rolled back; initial_seed_verified=$($result.initial_seed_verified).";return }
$verified=Invoke-ReleaseCheck @"
SET NOCOUNT ON;
$guard
IF @had088<>1 OR @had089<>1 OR @had093<>1
  THROW 53954,N'Released migration history was not found after commit.',1;
EXEC sys.sp_executesql N'$postCheckLiteral',N'@checkInitialTypes bit',@checkInitialTypes=0;
SELECT CONVERT(bit,1) AS checklists_bi_committed;
"@ 'read'
if($verified.checklists_bi_committed -ne $true){throw 'Checklists and BI SQL did not verify after commit.'}
Write-Output "PASS migrations 088/089 Checklists and 093 BI in PortalSAGWeb; initial_seed_verified=$($result.initial_seed_verified)."
