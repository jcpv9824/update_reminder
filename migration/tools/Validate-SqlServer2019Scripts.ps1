[CmdletBinding()]
param(
  [string]$SqlDirectory
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($SqlDirectory)) {
  $SqlDirectory = Join-Path $PSScriptRoot '..\sql'
}
$expected = @(
  '000_database_intake_readonly.sql',
  '001_prepare_production_mvp_database.sql',
  '002_migration_history_and_schemas.sql',
  '003_security_core.sql',
  '004_licensing_scheduling_workflow.sql',
  '005_settings_notifications_content_audit.sql',
  '006_staging.sql',
  '007_indexes_constraints_permissions.sql',
  '008_stage_projection_procedure.sql',
  '009_operational_load_control_and_core.sql',
  '010_operational_load_scheduling_workflow.sql',
  '011_operational_load_settings_content_notifications_audit.sql',
  '012_expand_task_source_identifiers.sql',
  '013_expand_entity_source_identifiers.sql',
  '014_correct_historical_task_orphan_projection.sql',
  '015_print_format_multiple_sources.sql',
  '016_public_download_video_assets_and_source_cleanup.sql',
  '017_normalize_domain_url_identity.sql',
  '018_expand_license_module_description.sql',
  '019_expand_notification_outbox_types.sql',
  '020_allow_outbox_attempt_completion.sql',
  '021_atomic_operational_refresh.sql',
  '022_refresh_print_source_assignments.sql',
  '023_enable_masters_report_outbox.sql',
  '024_s3_object_storage.sql',
  '025_separate_public_downloads_and_inline_files.sql',
  '026_guide_builder.sql',
  '027_integration_connections.sql',
  '028_company_logo_permissions.sql',
  '029_company_storage_labels.sql',
  '030_object_storage_profiles.sql',
  '031_catalog_source_bindings.sql',
  '032_catalog_task_execution.sql',
  '033_catalog_customer_snapshots.sql',
  '034_catalog_source_access.sql',
  '035_catalog_sag_discovery_evidence.sql',
  '036_catalog_physical_targets.sql',
  '037_catalog_reporting_profiles.sql',
  '038_catalog_match_key_registry.sql',
  '039_catalog_physical_registration_time.sql',
  '040_catalog_sag_license_module_map.sql',
  '041_catalog_sag_license_approval_versions.sql',
  '042_catalog_operational_links.sql',
  '043_catalog_domain_scope.sql',
  '044_catalog_schedule_operation_approvals.sql',
  '045_catalog_schedule_operation_token_check.sql',
  '046_catalog_schedule_population_approvals.sql',
  '047_catalog_manual_day_intents.sql',
  '048_catalog_task_origin_receipts.sql',
  '049_catalog_once_observations.sql',
  '050_catalog_once_completion_witnesses.sql',
  '051_catalog_refresh_queue.sql',
  '052_catalog_sag_company_evidence.sql',
  '053_catalog_sag_v2_publication.sql',
  '054_catalog_sql_target_instance_identity.sql',
  '055_catalog_sag_target_observations.sql',
  '056_catalog_sag_target_link_proof.sql',
  '057_catalog_sag_target_runtime_gate.sql',
  '058_catalog_sql_target_instance_enrollment.sql',
  '059_catalog_sag_v2_license_approval.sql',
  '060_user_business_areas.sql',
  '061_whats_new_configuration_and_permissions.sql',
  '062_whats_new_entries_and_testing.sql',
  '063_whats_new_reports_outbox.sql',
  '064_catalog_sag_owner_publisher.sql',
  '065_catalog_erp_owner_publisher.sql',
  '066_catalog_sag_database_names.sql',
  '067_catalog_sag_customer_directory.sql',
  '068_user_area.sql',
  '070_schedule_manual_environment.sql',
  '071_catalog_schedule_activation_snapshots.sql',
  '072_catalog_schedule_copy_intents.sql',
  '073_catalog_historical_schedule_company_locations.sql',
  '074_catalog_schedule_population_sag_v2.sql',
  '075_catalog_schedule_copy_proposals.sql',
  '076_catalog_schedule_copy_review_receipts.sql',
  '077_catalog_schedule_copy_review_consumption.sql',
  '078_catalog_schedule_draft_proposals.sql',
  '079_catalog_schedule_draft_review_receipts.sql',
  '080_catalog_schedule_draft_materialization.sql',
  '081_catalog_schedule_draft_runtime_execute.sql',
  '082_catalog_schedule_activation_seals.sql',
  '083_whats_new_retention.sql',
  '084_catalog_sag_target_exact_domain.sql',
  '085_checklists.sql',
  '086_whats_new_editor_systems.sql',
  '087_whats_new_web_menu_action.sql',
  '088_checklist_template_environment.sql',
  '089_checklist_optional_environment.sql',
  '093_bi_dashboard_types.sql',
  '094_catalog_erp_identity_index.sql',
  'qa_checklists_rollback_smoke.sql'
)

$resolvedSqlDirectory = (Resolve-Path -LiteralPath $SqlDirectory).Path
$missing = @($expected | Where-Object { -not (Test-Path -LiteralPath (Join-Path $resolvedSqlDirectory $_)) })
if ($missing.Count -gt 0) {
  throw "Missing required SQL migration scripts: $($missing -join ', ')"
}

$checklistsPath = Join-Path $resolvedSqlDirectory '085_checklists.sql'
$checklistsBytes = [IO.File]::ReadAllBytes($checklistsPath)
$checklistsHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $checklistsPath).Hash.ToLowerInvariant()
$checklistsManifestRows = @(Get-Content -LiteralPath (Join-Path $resolvedSqlDirectory 'MANIFEST.sha256') |
  Where-Object { $_ -match '^\S+\s+085_checklists\.sql\s*$' })
if ($checklistsBytes -contains 13 -or $checklistsManifestRows.Count -ne 1 -or
    $checklistsManifestRows[0] -cne "$checklistsHash  085_checklists.sql") {
  throw 'Migration 085 requires LF and exactly one matching SHA-256 entry in MANIFEST.sha256.'
}

$scriptDom = Get-ChildItem -Path 'C:\Program Files\Microsoft SQL Server Management Studio*' `
  -Filter 'Microsoft.SqlServer.TransactSql.ScriptDom.dll' -Recurse -ErrorAction SilentlyContinue |
  Select-Object -First 1

if (-not $scriptDom) {
  throw 'SQL Server ScriptDom was not found. Install SQL Server Management Studio 21 or provide an equivalent SQL Server 2019 parser.'
}

Add-Type -Path $scriptDom.FullName
$parser = [Microsoft.SqlServer.TransactSql.ScriptDom.TSql150Parser]::new($true)
$failed = $false

# Parse the assembled Checklists SQL without executing the migration runner.
$runnerPath = Join-Path $PSScriptRoot 'Apply-PortalSAGWeb-PendingMigrationsThroughSession.ps1'
$runnerAst = [ScriptBlock]::Create([IO.File]::ReadAllText($runnerPath)).Ast
$runnerBatches = @($runnerAst.FindAll({
  param($node)
  $node -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and
  $node.StringConstantType -eq 'DoubleQuotedHereString' -and
  ($node.Value.Contains("EXEC sys.sp_executesql N'`$sql';") -or $node.Value.Contains('AS checklists_ready;'))
}, $true))
if ($runnerBatches.Count -ne 2) { throw 'Expected the Checklists apply and verification batches.' }
$checklistsSqlLiteral = [IO.File]::ReadAllText($checklistsPath).Replace("'", "''")
foreach ($runnerBatch in $runnerBatches) {
  $batch = $runnerBatch.Value.Replace('$name', '085_checklists.sql').Replace('$hash', $checklistsHash).Replace('$sql', $checklistsSqlLiteral)
  $batchReader = [IO.StringReader]::new($batch)
  try {
    $batchErrors = $null
    $null = $parser.Parse($batchReader, [ref]$batchErrors)
    if ($batchErrors.Count) { throw "Invalid Checklists runner batch: $($batchErrors[0].Message)" }
  } finally { $batchReader.Dispose() }
}
Write-Host 'PASS Checklists runner SQL batches and SHA-256 manifest' -ForegroundColor Green

$combinedRunner = Join-Path $PSScriptRoot 'Apply-PortalSAGWeb-ChecklistsBiThroughSession.ps1'
$combinedSql = & $combinedRunner -Environment qa -Rehearse -RenderRehearsalSql -SqlDirectory $resolvedSqlDirectory
if ($combinedSql -isnot [string] -or $combinedSql -notmatch 'AS checklists_bi_release_passed') {
  throw 'Expected the rendered Checklists and BI release rehearsal batch.'
}
$combinedReader = [IO.StringReader]::new($combinedSql)
try {
  $combinedErrors = $null
  $null = $parser.Parse($combinedReader, [ref]$combinedErrors)
  if ($combinedErrors.Count) { throw "Invalid combined release runner batch: $($combinedErrors[0].Message)" }
} finally { $combinedReader.Dispose() }
Write-Host 'PASS Checklists 088/089 and BI 093 release runner SQL batch and SHA-256 pins' -ForegroundColor Green

# Validate the bytes reviewed by the isolated Novedades editor runner and parse
# both expanded SQL batches without opening a session.
$editorName = '086_whats_new_editor_systems.sql'
$editorPath = Join-Path $resolvedSqlDirectory $editorName
$editorBytes = [IO.File]::ReadAllBytes($editorPath)
$editorHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($editorBytes)).ToLowerInvariant()
$editorManifestRows = @(Get-Content -LiteralPath (Join-Path $resolvedSqlDirectory 'MANIFEST.sha256') |
  Where-Object { $_ -match '^\S+\s+086_whats_new_editor_systems\.sql\s*$' })
if ($editorBytes -contains 13 -or $editorManifestRows.Count -ne 1 -or
    $editorManifestRows[0] -cne "$editorHash  $editorName") {
  throw 'Migration 086 requires LF and exactly one matching SHA-256 entry in MANIFEST.sha256.'
}
$editorBatches = @($runnerAst.FindAll({
  param($node)
  $node -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and
  $node.StringConstantType -eq 'DoubleQuotedHereString' -and
  ($node.Value.Contains("EXEC sys.sp_executesql N'`$editorSqlLiteral';") -or
   $node.Value.Contains('AS whats_new_editor_ready;'))
}, $true))
if ($editorBatches.Count -ne 2) { throw 'Expected the Novedades editor apply and verification batches.' }
$editorSqlLiteral = [Text.Encoding]::UTF8.GetString($editorBytes).Replace("'", "''")
foreach ($editorBatch in $editorBatches) {
  $batch = $editorBatch.Value.Replace('$editorName', $editorName).Replace('$editorHash', $editorHash).Replace('$editorSqlLiteral', $editorSqlLiteral)
  $batchReader = [IO.StringReader]::new($batch)
  try {
    $batchErrors = $null
    $null = $parser.Parse($batchReader, [ref]$batchErrors)
    if ($batchErrors.Count) { throw "Invalid Novedades editor runner batch: $($batchErrors[0].Message)" }
  } finally { $batchReader.Dispose() }
}
Write-Host 'PASS Novedades editor runner SQL batches and SHA-256 manifest' -ForegroundColor Green

$webMenuName = '087_whats_new_web_menu_action.sql'
$webMenuPath = Join-Path $resolvedSqlDirectory $webMenuName
$webMenuBytes = [IO.File]::ReadAllBytes($webMenuPath)
$webMenuHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($webMenuBytes)).ToLowerInvariant()
$webMenuManifestRows = @(Get-Content -LiteralPath (Join-Path $resolvedSqlDirectory 'MANIFEST.sha256') |
  Where-Object { $_ -match '^\S+\s+087_whats_new_web_menu_action\.sql\s*$' })
if ($webMenuBytes -contains 13 -or $webMenuManifestRows.Count -ne 1 -or
    $webMenuManifestRows[0] -cne "$webMenuHash  $webMenuName") {
  throw 'Migration 087 requires LF and exactly one matching SHA-256 entry in MANIFEST.sha256.'
}
$webMenuBatches = @($runnerAst.FindAll({
  param($node)
  $node -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and
  $node.StringConstantType -eq 'DoubleQuotedHereString' -and
  ($node.Value.Contains('THROW 53606,') -or
   $node.Value.Contains("EXEC sys.sp_executesql N'`$webMenuSql';") -or
   $node.Value.Contains('AS whats_new_web_menu_ready;'))
}, $true))
if ($webMenuBatches.Count -ne 4) { throw 'Expected all four target-bound Novedades web menu batches.' }
$webMenuSql = [Text.Encoding]::UTF8.GetString($webMenuBytes).Replace("'", "''")
foreach ($webMenuBatch in $webMenuBatches) {
  if (-not $webMenuBatch.Value.StartsWith("IF DB_NAME()<>N'`$expectedDatabase'")) {
    throw 'Migration 087 batches must verify the actual database before querying or writing.'
  }
  $batch = $webMenuBatch.Value.Replace('$expectedDatabase', 'PortalSAGWeb-TEST').Replace('$name', $webMenuName).Replace('$hash', $webMenuHash).Replace('$webMenuSql', $webMenuSql)
  $batchReader = [IO.StringReader]::new($batch)
  try {
    $batchErrors = $null
    $null = $parser.Parse($batchReader, [ref]$batchErrors)
    if ($batchErrors.Count) { throw "Invalid Novedades web menu runner batch: $($batchErrors[0].Message)" }
  } finally { $batchReader.Dispose() }
}
Write-Host 'PASS Novedades web menu runner SQL batches and SHA-256 manifest' -ForegroundColor Green

foreach ($name in $expected) {
  $path = Join-Path $resolvedSqlDirectory $name
  $reader = [System.IO.StringReader]::new([System.IO.File]::ReadAllText($path))
  try {
    $parseErrors = $null
    $null = $parser.Parse($reader, [ref]$parseErrors)
  }
  finally {
    $reader.Dispose()
  }

  if ($parseErrors.Count -eq 0) {
    if ($name -ceq '094_catalog_erp_identity_index.sql') {
      # The renderer checks both manifest entries and the exact original and
      # rewritten dispatch hashes. Parse the actual generated batches offline.
      $renderer=Join-Path $PSScriptRoot 'Render-CatalogErpIdentityMaintenance.ps1'
      $rewrite=[IO.File]::ReadAllText($path)
      $baseline=[IO.File]::ReadAllText((Join-Path $resolvedSqlDirectory '065_catalog_erp_owner_publisher.sql'))
      $literal="N'((?:[^']|'')*)';"
      $dispatch=[regex]::Match($baseline,'EXEC sys\.sp_executesql '+$literal).Groups[1].Value.Replace("''","'")
      $parts=@{}
      foreach ($field in @('helperSql','oldMatch','newMatch','oldSeal','newSeal')) {
        $parts[$field]=[regex]::Match($rewrite,'DECLARE @'+$field+' nvarchar\(max\)='+$literal).Groups[1].Value.Replace("''","'")
        if (!$parts[$field]) { throw "Missing SQL fragment $field in $name" }
      }
      $batches=@{
        indexed_dispatch=$dispatch.Replace($parts.oldMatch,$parts.newMatch).Replace($parts.oldSeal,$parts.newSeal)
        helper=$parts.helperSql
      }
      foreach ($environment in @('qa','production')) {
        foreach ($action in @('Status','Backfill','Rollback')) {
          $batch=& $renderer -Environment $environment -Action $action -SqlDirectory $resolvedSqlDirectory
          if ($batch -isnot [string]) { throw "Invalid ERP maintenance batch $environment/$action" }
          $batches["$environment/$action"]=$batch
        }
      }
      $migrationRenderer=Join-Path $PSScriptRoot 'Render-CatalogErpIdentityMigration.ps1'
      foreach ($environment in @('qa','production')) {
        foreach ($action in @('Rehearse','Apply')) {
          $batch=& $migrationRenderer -Environment $environment -Action $action -SqlDirectory $resolvedSqlDirectory
          if ($batch -isnot [string]) { throw "Invalid ERP migration batch $environment/$action" }
          $batches["$environment/$action"]=$batch
        }
      }
      foreach ($entry in $batches.GetEnumerator()) {
        $reader=[IO.StringReader]::new($entry.Value)
        try {
          $moduleErrors=$null
          $null=$parser.Parse($reader,[ref]$moduleErrors)
        } finally { $reader.Dispose() }
        if ($moduleErrors.Count) { throw "Invalid ERP SQL $($entry.Key): $($moduleErrors[0].Message)" }
      }
      Write-Host 'PASS ERP dispatch, helper and QA/production migration and maintenance batches' -ForegroundColor Green
    }
    if ($name -ceq '084_catalog_sag_target_exact_domain.sql') {
      $rewrite=[System.IO.File]::ReadAllText($path)
      $anchor=[regex]::Match($rewrite,"DECLARE @anchor084 nvarchar\(256\)=N'((?:[^']|'')*)';")
      $predicate=[regex]::Match($rewrite,"DECLARE @predicate084 nvarchar\(1000\)=N'((?:[^']|'')*)';")
      $historyAnchor=[regex]::Match($rewrite,"DECLARE @historicalAnchor084 nvarchar\(256\)=N'((?:[^']|'')*)';")
      $historyReplacement=[regex]::Match($rewrite,"DECLARE @historicalReplacement084 nvarchar\(256\)=N'((?:[^']|'')*)';")
      if (-not ($anchor.Success -and $predicate.Success -and $historyAnchor.Success -and $historyReplacement.Success)) {
        throw "Missing the reviewed module rewrites in $name."
      }
      $earlier=@(
        @{file='056_catalog_sag_target_link_proof.sql'; procedure='verify_catalog_sag_target_link_internal'},
        @{file='057_catalog_sag_target_runtime_gate.sql'; procedure='read_catalog_sag_target_link_candidates'},
        @{file='073_catalog_historical_schedule_company_locations.sql'; procedure='verify_catalog_historical_schedule_company_locations'; historical=$true}
      )
      foreach($target in $earlier) {
        if($target.historical) {
          $literal=$historyAnchor.Groups[1].Value.Replace("''","'")
          $replacement=$historyReplacement.Groups[1].Value.Replace("''","'")
        } else {
          $literal=$anchor.Groups[1].Value.Replace("''","'")
          $replacement=$literal+$predicate.Groups[1].Value.Replace("''","'")
        }
        $source=[System.IO.File]::ReadAllText((Join-Path $resolvedSqlDirectory $target.file))
        $body=[regex]::Match($source,"EXEC sys\.sp_executesql N'(CREATE OR ALTER PROCEDURE settings\."+
          $target.procedure+"\b(?:[^']|'')*)';").Groups[1].Value.Replace("''","'")
        $bodyHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::Unicode.GetBytes($body.Replace("`r",''))))
        if ([regex]::Matches($body,[regex]::Escape($literal)).Count -ne 1 -or -not $rewrite.Contains("0x$bodyHash")) {
          throw "Unexpected predecessor definition or rewrite anchor: $($target.procedure)."
        }
        $moduleReader=[System.IO.StringReader]::new($body.Replace($literal,$replacement))
        try {
          $moduleErrors=$null
          $null=$parser.Parse($moduleReader,[ref]$moduleErrors)
        } finally { $moduleReader.Dispose() }
        if($moduleErrors.Count){
          throw "Invalid rewritten SQL Server 2019 module $($target.procedure): $($moduleErrors[0].Message)"
        }
      }
    }
    if ($name -cin @('064_catalog_sag_owner_publisher.sql','065_catalog_erp_owner_publisher.sql','066_catalog_sag_database_names.sql','067_catalog_sag_customer_directory.sql',
      '072_catalog_schedule_copy_intents.sql','073_catalog_historical_schedule_company_locations.sql','074_catalog_schedule_population_sag_v2.sql',
      '075_catalog_schedule_copy_proposals.sql','076_catalog_schedule_copy_review_receipts.sql','077_catalog_schedule_copy_review_consumption.sql',
      '078_catalog_schedule_draft_proposals.sql','079_catalog_schedule_draft_review_receipts.sql','080_catalog_schedule_draft_materialization.sql',
      '082_catalog_schedule_activation_seals.sql','083_whats_new_retention.sql')) {
      # The outer parser sees these fixed module definitions only as string
      # literals; independently parse each batch that SQL Server will compile.
      $moduleText=[System.IO.File]::ReadAllText($path)
      $modules=[regex]::Matches($moduleText,"EXEC sys\.sp_executesql N'((?:[^']|'')*)';")
      $expectedModules=if($name -ceq '072_catalog_schedule_copy_intents.sql'){2}
        elseif($name -eq '073_catalog_historical_schedule_company_locations.sql'){3}
        elseif($name -eq '074_catalog_schedule_population_sag_v2.sql'){1}
        elseif($name -eq '075_catalog_schedule_copy_proposals.sql'){2}
        elseif($name -eq '076_catalog_schedule_copy_review_receipts.sql'){3}
        elseif($name -eq '077_catalog_schedule_copy_review_consumption.sql'){1}
        elseif($name -eq '078_catalog_schedule_draft_proposals.sql'){4}
        elseif($name -eq '079_catalog_schedule_draft_review_receipts.sql'){3}
        elseif($name -eq '080_catalog_schedule_draft_materialization.sql'){3}
        elseif($name -eq '082_catalog_schedule_activation_seals.sql'){4}
        elseif($name -eq '083_whats_new_retention.sql'){1}
        elseif($name -cin @('066_catalog_sag_database_names.sql','067_catalog_sag_customer_directory.sql')){3}else{4}
      if($modules.Count -ne $expectedModules){
        throw "Expected exactly $expectedModules fixed module definitions in $name."
      }
      foreach($module in $modules){
        $moduleReader=[System.IO.StringReader]::new($module.Groups[1].Value.Replace("''","'"))
        try {
          $moduleErrors=$null
          $null=$parser.Parse($moduleReader,[ref]$moduleErrors)
        } finally {
          $moduleReader.Dispose()
        }
        if($moduleErrors.Count){
          throw "Invalid nested SQL Server 2019 module in ${name}: $($moduleErrors[0].Message)"
        }
      }
    }
    Write-Host "PASS $name" -ForegroundColor Green
    continue
  }

  $failed = $true
  Write-Host "FAIL $name" -ForegroundColor Red
  foreach ($parseError in $parseErrors) {
    Write-Host ("  line {0}, column {1}: {2}" -f $parseError.Line, $parseError.Column, $parseError.Message)
  }
}

if ($failed) {
  exit 1
}

Write-Host 'All scripts parse successfully with the SQL Server 2019 (TSql150) grammar.' -ForegroundColor Cyan
