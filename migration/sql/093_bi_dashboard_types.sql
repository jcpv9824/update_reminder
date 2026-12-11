/* Portal SAG Web - 093. Tableros BI: maestro de tipos de tablero, SQL Server 2019 / compatibility 150.
   Additive only: one new table, three permission keys and a four-row seed (only when the table is empty).
   Rerunnable: an existing complete table is kept as is; missing permission keys or grants are added. */
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;

IF CONVERT(varbinary(256),DB_NAME()) NOT IN (CONVERT(varbinary(256),N'PortalSAGWeb'), CONVERT(varbinary(256),N'PortalSAGWeb-TEST'))
  THROW 53650, N'093 requires an exact Portal SAG Web database name.', 1;
IF CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<>15
   OR (SELECT compatibility_level FROM sys.databases WHERE database_id=DB_ID())<>150
  THROW 53651, N'093 requires SQL Server 2019 at compatibility level 150.', 1;
IF SCHEMA_ID(N'implementation') IS NULL OR DATABASE_PRINCIPAL_ID(N'portal_runtime') IS NULL
   OR OBJECT_ID(N'security.users',N'U') IS NULL OR OBJECT_ID(N'security.permissions',N'U') IS NULL
   OR OBJECT_ID(N'security.role_permissions',N'U') IS NULL
   OR NOT EXISTS (SELECT 1 FROM security.roles WHERE role_id=N'super_admin' AND active=1 AND protected_role=1)
  THROW 53652, N'093 requires the implementation schema, runtime role, permission catalog and protected administrator.', 1;

BEGIN TRY
BEGIN TRANSACTION;

DECLARE @ddl_lock int;
EXEC @ddl_lock=sys.sp_getapplock @Resource=N'PortalSAGWeb:migration:093', @LockMode=N'Exclusive',
  @LockOwner=N'Transaction', @LockTimeout=30000;
IF @ddl_lock<0 THROW 53653, N'Could not acquire the migration 093 lock.', 1;

IF OBJECT_ID(N'implementation.bi_dashboard_types',N'U') IS NULL
BEGIN
  CREATE TABLE implementation.bi_dashboard_types
  (
    id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_bi_dashboard_types PRIMARY KEY,
    name nvarchar(80) NOT NULL,
    json_type nvarchar(50) COLLATE Modern_Spanish_CI_AI NOT NULL,
    menu_code varchar(30) NOT NULL,
    sort_order int NOT NULL,
    active bit NOT NULL CONSTRAINT DF_bi_dashboard_types_active DEFAULT 1,
    first_used_at datetime2(3) NULL,
    created_by bigint NULL,
    created_at datetime2(3) NOT NULL CONSTRAINT DF_bi_dashboard_types_created DEFAULT SYSUTCDATETIME(),
    updated_by bigint NULL,
    updated_at datetime2(3) NOT NULL CONSTRAINT DF_bi_dashboard_types_updated DEFAULT SYSUTCDATETIME(),
    row_version rowversion NOT NULL,
    CONSTRAINT UX_bi_dashboard_types_json UNIQUE (json_type),
    CONSTRAINT UX_bi_dashboard_types_menu UNIQUE (menu_code),
    CONSTRAINT CK_bi_dashboard_types_menu CHECK (menu_code LIKE 'INF[0-9]%'),
    CONSTRAINT CK_bi_dashboard_types_name CHECK (LEN(name)>0),
    CONSTRAINT CK_bi_dashboard_types_json CHECK (LEN(json_type)>0),
    CONSTRAINT FK_bi_dashboard_types_creator FOREIGN KEY(created_by) REFERENCES security.users(user_key),
    CONSTRAINT FK_bi_dashboard_types_updater FOREIGN KEY(updated_by) REFERENCES security.users(user_key)
  );
END;

-- An existing table must be the complete 093 table; never patch a foreign shape silently.
IF (SELECT COUNT(*) FROM sys.key_constraints
    WHERE parent_object_id=OBJECT_ID(N'implementation.bi_dashboard_types')
      AND name IN (N'PK_bi_dashboard_types',N'UX_bi_dashboard_types_json',N'UX_bi_dashboard_types_menu'))<>3
   OR (SELECT COUNT(*) FROM sys.columns
    WHERE object_id=OBJECT_ID(N'implementation.bi_dashboard_types')
      AND name IN (N'id',N'name',N'json_type',N'menu_code',N'sort_order',N'active',N'first_used_at',
                   N'created_by',N'created_at',N'updated_by',N'updated_at',N'row_version'))<>12
  THROW 53654, N'Partial BI dashboard types schema detected. Review the target without writes.', 1;

-- Seed only an empty table: administrator edits and new types are never rewritten.
IF NOT EXISTS (SELECT 1 FROM implementation.bi_dashboard_types WITH (UPDLOCK,HOLDLOCK))
  INSERT implementation.bi_dashboard_types(name,json_type,menu_code,sort_order) VALUES
    (N'BI Contable',N'Contable','INF21',1),
    (N'BI Comercial',N'Comercial','INF25',2),
    (N'BI Citas',N'Citas','INF26',3),
    (N'BI Inventarios',N'Inventario','INF29',4);

-- Narrow object-level grants; types are deactivated, never deleted.
GRANT SELECT,INSERT,UPDATE ON OBJECT::implementation.bi_dashboard_types TO portal_runtime;
DENY DELETE ON OBJECT::implementation.bi_dashboard_types TO portal_runtime;

DECLARE @permissions TABLE (permission_key nvarchar(160) NOT NULL PRIMARY KEY,
  module_key nvarchar(80) NOT NULL, option_key nvarchar(100) NOT NULL,
  action_key nvarchar(80) NOT NULL, label nvarchar(200) NOT NULL, area nvarchar(80) NOT NULL);
INSERT @permissions(permission_key,module_key,option_key,action_key,label,area) VALUES
  (N'implementation.bi_dashboards.view',N'implementation',N'bi_dashboards',N'view',N'Ver',N'Tableros BI'),
  (N'implementation.bi_dashboards.apply',N'implementation',N'bi_dashboards',N'apply',N'Aplicar tableros BI',N'Tableros BI'),
  (N'configuration.bi_dashboard_types.view',N'configuration',N'bi_dashboard_types',N'view',N'Entrar (ver, crear y editar tipos)',N'Tipos de tablero BI');

-- Add only what is missing; existing definitions and grants are preserved.
INSERT security.permissions(permission_key,module_key,option_key,action_key,label,description,active)
SELECT d.permission_key,d.module_key,d.option_key,d.action_key,d.label,d.area+N' / '+d.label,1
FROM @permissions AS d
WHERE NOT EXISTS (SELECT 1 FROM security.permissions AS p WITH (UPDLOCK,HOLDLOCK) WHERE p.permission_key=d.permission_key);
INSERT security.role_permissions(role_id,permission_key,granted_by)
SELECT N'super_admin',d.permission_key,N'migration-093'
FROM @permissions AS d
WHERE NOT EXISTS (SELECT 1 FROM security.role_permissions AS rp WITH (UPDLOCK,HOLDLOCK)
                  WHERE rp.role_id=N'super_admin' AND rp.permission_key=d.permission_key);

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
    WHERE parent_object_id=OBJECT_ID(N'implementation.bi_dashboard_types') AND name=N'CK_bi_dashboard_types_menu')
   OR (SELECT COUNT(*) FROM implementation.bi_dashboard_types)<1
   OR (SELECT COUNT(*) FROM security.role_permissions AS rp JOIN security.permissions AS p ON p.permission_key=rp.permission_key
       WHERE rp.role_id=N'super_admin' AND p.active=1 AND p.permission_key IN
       (N'implementation.bi_dashboards.view',N'implementation.bi_dashboards.apply',N'configuration.bi_dashboard_types.view'))<>3
  THROW 53655, N'093 failed its postconditions: the types table, its seed or the protected grants are missing.', 1;

COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;

PRINT N'093 complete: BI dashboard types and permission catalog.';
