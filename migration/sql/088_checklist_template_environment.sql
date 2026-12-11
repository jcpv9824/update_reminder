/* Portal SAG Web - template environment metadata and immutable checklist history.
   SQL Server 2019 / compatibility 150. Additive and rerunnable; no template
   retirement, grants, version transitions, or existing checklist rewrites. */
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF DB_NAME() NOT IN (N'PortalSAGWeb-TEST',N'PortalSAGWeb')
  THROW 53610,N'088 may only run on a designated Portal SAG Web database.',1;
IF CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<15
   OR (SELECT compatibility_level FROM sys.databases WHERE database_id=DB_ID())<150
  THROW 53611,N'088 requires SQL Server 2019 or later at compatibility level 150 or higher.',1;
IF NOT EXISTS (SELECT 1 FROM migration.schema_migrations WHERE migration_version='085' AND succeeded=1)
   OR OBJECT_ID(N'implementation.checklist_templates',N'U') IS NULL
   OR OBJECT_ID(N'implementation.checklist_template_versions',N'U') IS NULL
   OR OBJECT_ID(N'implementation.implementation_checklists',N'U') IS NULL
  THROW 53612,N'088 requires the complete Checklists migration 085.',1;

BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @lock int;
  EXEC @lock=sys.sp_getapplock @Resource=N'PortalSAGWeb:migration:088',@LockMode=N'Exclusive',
    @LockOwner=N'Transaction',@LockTimeout=30000;
  IF @lock<0 THROW 53613,N'Could not acquire the migration 088 lock.',1;

  DECLARE @columns int=(SELECT COUNT(*) FROM sys.columns
    WHERE object_id=OBJECT_ID(N'implementation.checklist_templates')
      AND name IN (N'default_environment',N'ask_environment_on_create',N'environment_review_required'));
  IF @columns NOT IN (0,3)
    THROW 53614,N'Partial checklist environment metadata detected. Review without writes.',1;

  IF @columns=0
  BEGIN
    ALTER TABLE implementation.checklist_templates ADD
      default_environment varchar(12) COLLATE Latin1_General_100_BIN2 NOT NULL
        CONSTRAINT DF_checklist_templates_default_environment DEFAULT ('testing'),
      ask_environment_on_create bit NOT NULL
        CONSTRAINT DF_checklist_templates_ask_environment DEFAULT (0),
      environment_review_required bit NOT NULL
        CONSTRAINT DF_checklist_templates_environment_review DEFAULT (0),
      CONSTRAINT CK_checklist_templates_default_environment
        CHECK (default_environment IN ('testing','production','demo'));

    -- Compile this statement after the columns are added. Reapplying the
    -- migration must never reset a later edit or re-raise a cleared review.
    EXEC sys.sp_executesql N'
      UPDATE t SET ask_environment_on_create=ISNULL(v.requires_environment,CONVERT(bit,0)),
                   environment_review_required=1
      FROM implementation.checklist_templates AS t
      OUTER APPLY (
        SELECT TOP (1) versions.requires_environment
        FROM implementation.checklist_template_versions AS versions
        WHERE versions.template_id=t.id AND versions.deleted_at IS NULL
        ORDER BY CASE versions.status WHEN ''current'' THEN 1 WHEN ''editing'' THEN 2 ELSE 3 END,
                 versions.number DESC
      ) AS v;';
  END;

  -- Keep the historical FK including requires_environment. That flag remains
  -- an immutable pin to the selected version, not the new template UI policy.
  -- Existing NULL environments remain valid for legacy versions with bit 0.
  IF OBJECT_ID(N'implementation.CK_implementation_checklists_environment_v2',N'C') IS NULL
  BEGIN
    IF OBJECT_ID(N'implementation.CK_implementation_checklists_environment',N'C') IS NULL
      THROW 53615,N'Expected checklist environment constraint was not found.',1;
    ALTER TABLE implementation.implementation_checklists
      DROP CONSTRAINT CK_implementation_checklists_environment;
    ALTER TABLE implementation.implementation_checklists WITH CHECK
      ADD CONSTRAINT CK_implementation_checklists_environment_v2 CHECK (
        (environment IS NOT NULL AND environment IN ('testing','production','demo'))
        OR (environment IS NULL AND requires_environment=0));
  END;

  IF (SELECT COUNT(*) FROM sys.columns
      WHERE object_id=OBJECT_ID(N'implementation.checklist_templates') AND is_nullable=0
        AND ((name=N'default_environment' AND TYPE_NAME(system_type_id)=N'varchar' AND max_length=12)
          OR (name IN (N'ask_environment_on_create',N'environment_review_required') AND TYPE_NAME(system_type_id)=N'bit')))<>3
     OR (SELECT COUNT(*) FROM sys.check_constraints
         WHERE is_disabled=0 AND is_not_trusted=0 AND
           ((parent_object_id=OBJECT_ID(N'implementation.checklist_templates') AND name=N'CK_checklist_templates_default_environment')
            OR (parent_object_id=OBJECT_ID(N'implementation.implementation_checklists') AND name=N'CK_implementation_checklists_environment_v2')))<>2
     OR NOT EXISTS (SELECT 1 FROM sys.foreign_keys
        WHERE parent_object_id=OBJECT_ID(N'implementation.implementation_checklists')
          AND name=N'FK_implementation_checklists_version' AND is_disabled=0 AND is_not_trusted=0)
    THROW 53616,N'088 checklist environment schema did not pass verification.',1;
  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
