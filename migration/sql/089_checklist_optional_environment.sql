/* Portal SAG Web — make the checklist environment optional (D7).
   SQL Server 2019 / compatibility 150. Preserve checklist rows, version pins,
   and uniqueness on (client, template, environment_key). */
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF DB_NAME() NOT IN (N'PortalSAGWeb-TEST',N'PortalSAGWeb')
  THROW 53630,N'089 may only run on a designated Portal SAG Web database.',1;
IF CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<15
   OR (SELECT compatibility_level FROM sys.databases WHERE database_id=DB_ID())<150
  THROW 53631,N'089 requires SQL Server 2019 with compatibility level 150 or higher.',1;
IF NOT EXISTS (SELECT 1 FROM migration.schema_migrations WHERE migration_version='088' AND succeeded=1)
   OR OBJECT_ID(N'implementation.checklist_templates',N'U') IS NULL
   OR OBJECT_ID(N'implementation.implementation_checklists',N'U') IS NULL
  THROW 53632,N'089 requires the complete migration 088.',1;

BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @lock int;
  EXEC @lock=sys.sp_getapplock @Resource=N'PortalSAGWeb:migration:089',@LockMode=N'Exclusive',
    @LockOwner=N'Transaction',@LockTimeout=30000;
  IF @lock<0 THROW 53633,N'Could not acquire the migration 089 lock.',1;

  DECLARE @templateModeCheck int=OBJECT_ID(N'implementation.CK_checklist_templates_environment_mode',N'C');
  DECLARE @checklistEnvironmentCheck int=OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v3',N'C');
  IF (@templateModeCheck IS NULL AND @checklistEnvironmentCheck IS NOT NULL)
     OR (@templateModeCheck IS NOT NULL AND @checklistEnvironmentCheck IS NULL)
    THROW 53634,N'Partial checklist environment policy detected. Review without writes.',1;

  IF @templateModeCheck IS NULL
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM sys.columns
        WHERE object_id=OBJECT_ID(N'implementation.checklist_templates')
          AND name=N'default_environment' AND is_nullable=0 AND max_length=12
          AND collation_name=N'Latin1_General_100_BIN2')
       OR OBJECT_ID(N'implementation.DF_checklist_templates_default_environment',N'D') IS NULL
       OR OBJECT_ID(N'implementation.CK_checklist_templates_default_environment',N'C') IS NULL
       OR OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v2',N'C') IS NULL
      THROW 53635,N'Expected 088 environment columns and constraints were not found.',1;

    ALTER TABLE implementation.checklist_templates
      DROP CONSTRAINT DF_checklist_templates_default_environment, CK_checklist_templates_default_environment;
    ALTER TABLE implementation.checklist_templates
      ALTER COLUMN default_environment varchar(12) COLLATE Latin1_General_100_BIN2 NULL;

    -- Preserve user-selected fixed environments. Old migration placeholders
    -- and templates that ask at creation no longer supply a fallback.
    EXEC sys.sp_executesql N'
      UPDATE implementation.checklist_templates
      SET default_environment=NULL,environment_review_required=0
      WHERE ask_environment_on_create=1 OR environment_review_required=1;';

    ALTER TABLE implementation.checklist_templates WITH CHECK
      ADD CONSTRAINT CK_checklist_templates_environment_mode CHECK (
        environment_review_required=0 AND
        (default_environment IS NULL OR
          (ask_environment_on_create=0 AND default_environment IN ('testing','production','demo'))));
    ALTER TABLE implementation.implementation_checklists
      DROP CONSTRAINT CK_implementation_checklists_environment_v2;
    ALTER TABLE implementation.implementation_checklists WITH CHECK
      ADD CONSTRAINT CK_implementation_checklists_environment_v3 CHECK (
        environment IS NULL OR environment IN ('testing','production','demo'));
  END;

  IF NOT EXISTS (SELECT 1 FROM sys.columns
       WHERE object_id=OBJECT_ID(N'implementation.checklist_templates')
         AND name=N'default_environment' AND is_nullable=1 AND max_length=12
         AND collation_name=N'Latin1_General_100_BIN2')
     OR (SELECT COUNT(*) FROM sys.check_constraints
         WHERE is_disabled=0 AND is_not_trusted=0
         AND ((parent_object_id=OBJECT_ID(N'implementation.checklist_templates') AND name=N'CK_checklist_templates_environment_mode')
           OR (parent_object_id=OBJECT_ID(N'implementation.implementation_checklists') AND name=N'CK_implementation_checklists_environment_v3')))<>2
     OR NOT EXISTS (SELECT 1 FROM sys.foreign_keys
         WHERE parent_object_id=OBJECT_ID(N'implementation.implementation_checklists')
           AND name=N'FK_implementation_checklists_version' AND is_disabled=0 AND is_not_trusted=0)
     OR NOT EXISTS (SELECT 1 FROM sys.indexes
         WHERE object_id=OBJECT_ID(N'implementation.implementation_checklists')
           AND name=N'UX_implementation_checklists_active_progress' AND is_unique=1 AND is_disabled=0)
    THROW 53636,N'089 checklist environment schema did not pass verification.',1;
  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
