/* Portal SAG Web - 087. Add only the missing configurable action.
   Existing rows (including an administrator-created equivalent) are preserved. */
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF DB_NAME() NOT IN (N'PortalSAGWeb',N'PortalSAGWeb-TEST')
  THROW 53600,N'Wrong database.',1;
IF CAST(SERVERPROPERTY('ProductMajorVersion') AS INT)<>15
  OR NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND compatibility_level=150)
  THROW 53601,N'SQL Server 2019, compatibility level 150 is required.',1;
IF OBJECT_ID(N'whats_new.action_catalog',N'U') IS NULL
  THROW 53602,N'Migration 061 is required.',1;

BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @lock_result INT;
  EXEC @lock_result=sys.sp_getapplock @Resource=N'PortalSAGWeb:087:WhatsNewWebMenuAction',
    @LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
  IF @lock_result<0
    THROW 53603,N'Could not acquire the migration 087 lock.',1;

  IF NOT EXISTS (SELECT 1 FROM whats_new.action_catalog WITH (UPDLOCK,HOLDLOCK)
    WHERE code='correr_menu_web' OR label=N'Correr la última versión del menú web')
    INSERT whats_new.action_catalog(source_id,code,label,sort_order,active,is_other,created_by,updated_by)
      VALUES (N'whats-new-action-correr-menu-web','correr_menu_web',
        N'Correr la última versión del menú web',4,1,0,N'migration-087',N'migration-087');

  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
