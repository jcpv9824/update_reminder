/* Portal SAG Web - Novedades: multi-system membership and free route origin.
   SQL Server 2019 / compatibility level 150. No history or header rows are rewritten. */
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF DB_NAME() NOT IN (N'PortalSAGWeb',N'PortalSAGWeb-TEST')
  THROW 53590,N'Wrong database for migration 086.',1;
IF CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<>15
  OR (SELECT compatibility_level FROM sys.databases WHERE database_id=DB_ID())<>150
  THROW 53591,N'Migration 086 requires SQL Server 2019 at compatibility level 150.',1;
IF OBJECT_ID(N'migration.schema_migrations',N'U') IS NULL
  THROW 53592,N'Migration history is missing.',1;
IF NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='062' AND succeeded=1)
  OR OBJECT_ID(N'whats_new.entries',N'U') IS NULL
  OR OBJECT_ID(N'whats_new.entry_routes',N'U') IS NULL
  OR DATABASE_PRINCIPAL_ID(N'portal_runtime') IS NULL
  THROW 53593,N'Migration 086 requires the Novedades tables and runtime role from 061/062.',1;

BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @editor_lock int;
  EXEC @editor_lock=sys.sp_getapplock @Resource=N'PortalSAGWeb:migration:086', @LockMode=N'Exclusive',
    @LockOwner=N'Transaction', @LockTimeout=30000;
  IF @editor_lock<0 THROW 53594,N'Could not acquire the migration 086 lock.',1;

  IF OBJECT_ID(N'whats_new.entry_systems',N'U') IS NULL AND COL_LENGTH(N'whats_new.entry_routes',N'via_text') IS NULL
  BEGIN
    IF OBJECT_ID(N'whats_new.CK_entries_system',N'C') IS NULL
      OR OBJECT_ID(N'whats_new.CK_entries_nuevo_publish',N'C') IS NULL
      OR OBJECT_ID(N'whats_new.CK_entry_routes_via',N'C') IS NULL
      THROW 53595,N'Unexpected predecessor constraints for migration 086.',1;

    -- Keep the nullable scalar for compatibility and CK_entries_complete.
    -- Hold the entries schema modification lock through the backfill and commit.
    ALTER TABLE whats_new.entries DROP CONSTRAINT CK_entries_system, CK_entries_nuevo_publish;
    ALTER TABLE whats_new.entries WITH CHECK ADD CONSTRAINT CK_entries_system
      CHECK (system_code IS NULL OR system_code IN ('sag_web','sag_clasico','sag_admin'));

    CREATE TABLE whats_new.entry_systems
    (
      entry_key bigint NOT NULL,
      system_code varchar(20) COLLATE Latin1_General_100_BIN2 NOT NULL,
      CONSTRAINT PK_entry_systems PRIMARY KEY CLUSTERED(entry_key,system_code),
      CONSTRAINT FK_entry_systems_entry FOREIGN KEY(entry_key) REFERENCES whats_new.entries(entry_key),
      CONSTRAINT CK_entry_systems_code CHECK (system_code IN ('sag_web','sag_clasico','sag_admin')
        AND DATALENGTH(system_code)=LEN(system_code))
    );
    CREATE INDEX IX_entry_systems_system ON whats_new.entry_systems(system_code,entry_key);

    -- Every prior non-null scalar, regardless of status, becomes one membership.
    -- Preserve the spelling and rowversion of the old header; canonicalize only the new row.
    INSERT whats_new.entry_systems(entry_key,system_code)
    SELECT entry_key,LOWER(RTRIM(system_code)) FROM whats_new.entries WHERE system_code IS NOT NULL;
    IF (SELECT COUNT_BIG(*) FROM whats_new.entries WHERE system_code IS NOT NULL)<>
       (SELECT COUNT_BIG(*) FROM whats_new.entry_systems)
      THROW 53596,N'Migration 086 membership backfill did not reconcile.',1;

    ALTER TABLE whats_new.entry_routes DROP CONSTRAINT CK_entry_routes_via;
    -- An incomplete draft may keep empty free text; publication validates its content.
    ALTER TABLE whats_new.entry_routes WITH CHECK ADD via_text nvarchar(120) NULL,
      CONSTRAINT CK_entry_routes_via CHECK (
        (via_code IN ('barra_navegacion','barra_lateral') AND via_text IS NULL)
        OR (via_code='texto' AND via_text IS NOT NULL));

    GRANT SELECT, INSERT, DELETE ON OBJECT::whats_new.entry_systems TO portal_runtime;
    -- Migration 061 grants UPDATE at schema scope; the new membership objects are insert/delete only.
    -- No existing object's permissions, role membership or server/database login is modified.
    DENY UPDATE ON OBJECT::whats_new.entry_systems TO portal_runtime;
  END;

  IF OBJECT_ID(N'whats_new.entry_systems',N'U') IS NULL
    OR ISNULL(COL_LENGTH(N'whats_new.entry_routes',N'via_text'),0)<>240
    OR OBJECT_ID(N'whats_new.CK_entries_nuevo_publish',N'C') IS NOT NULL
    OR (SELECT COUNT(*) FROM sys.check_constraints WHERE is_disabled=0 AND is_not_trusted=0 AND object_id IN
      (OBJECT_ID(N'whats_new.CK_entries_system'), OBJECT_ID(N'whats_new.CK_entries_complete'),
       OBJECT_ID(N'whats_new.CK_entries_nuevo_fields'), OBJECT_ID(N'whats_new.CK_entry_routes_via'),
       OBJECT_ID(N'whats_new.CK_entry_systems_code')))<>5
    OR (SELECT COUNT(*) FROM sys.foreign_keys WHERE is_disabled=0 AND is_not_trusted=0 AND object_id IN
      (OBJECT_ID(N'whats_new.FK_entries_initial_tester'),OBJECT_ID(N'whats_new.FK_entry_systems_entry')))<>2
    THROW 53597,N'Migration 086 postconditions failed, including any partial install.',1;

  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
