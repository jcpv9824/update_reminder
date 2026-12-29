/* ERP historical identity lookup. 065 remains the publication contract.
   Index each sealed revision inside the publication transaction. Older
   revisions remain authoritative until covered. Never rebuild historical
   revisions or alter the reader eligibility and expiration rules. */
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
DECLARE @previousLockTimeout int=@@LOCK_TIMEOUT;
SET LOCK_TIMEOUT 5000;
DECLARE @owns094 bit=CASE WHEN @@TRANCOUNT=0 THEN 1 ELSE 0 END;
BEGIN TRY
  IF @owns094=1 BEGIN TRANSACTION;
  IF NOT ((DB_NAME() COLLATE Latin1_General_100_BIN2=N'PortalSAGWeb' AND DATALENGTH(DB_NAME())=24)
      OR (DB_NAME() COLLATE Latin1_General_100_BIN2=N'PortalSAGWeb-TEST' AND DATALENGTH(DB_NAME())=34))
    OR CAST(SERVERPROPERTY(N'ProductMajorVersion') AS int)<>15
    OR NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND compatibility_level=150
      AND is_read_only=0 AND collation_name COLLATE Latin1_General_100_BIN2=N'Modern_Spanish_CI_AS')
    THROW 59401,N'Expected the writable Portal database on SQL Server 2019 compatibility 150.',1;
  DECLARE @lock094 int;
  EXEC @lock094=sys.sp_getapplock @Resource=N'portal-sag:migration:094:erp-owner-publisher',
    @LockMode=N'Exclusive',@LockOwner=N'Transaction',@DbPrincipal=N'public',@LockTimeout=5000;
  IF @lock094<0 THROW 59402,N'Could not reserve migration 094.',1;
  IF NOT EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='065' AND succeeded=1)
    THROW 59403,N'Expected the installed owner publisher migration 065.',1;

  DECLARE @delegate094 int=DATABASE_PRINCIPAL_ID(N'portal_catalog_erp_owner_delegate'),@dbo094 int=DATABASE_PRINCIPAL_ID(N'dbo');
  IF NOT EXISTS(SELECT 1 FROM sys.database_principals WHERE principal_id=@delegate094
      AND type='S' AND authentication_type=0 AND name COLLATE Latin1_General_100_BIN2=N'portal_catalog_erp_owner_delegate')
    OR EXISTS(SELECT 1 FROM sys.database_role_members WHERE member_principal_id=@delegate094)
    OR EXISTS(SELECT 1 FROM sys.database_permissions WHERE grantor_principal_id=@delegate094
      OR (grantee_principal_id=@delegate094 AND NOT (class=0 AND major_id=0 AND minor_id=0
        AND state='G' AND permission_name='CONNECT' AND grantor_principal_id=@dbo094)))
    OR EXISTS(SELECT 1 FROM sys.schemas WHERE principal_id=@delegate094)
    OR EXISTS(SELECT 1 FROM sys.objects WHERE principal_id=@delegate094)
    OR EXISTS(SELECT 1 FROM sys.database_principals WHERE owning_principal_id=@delegate094)
    THROW 59403,N'The ERP owner module delegate must be an unprivileged no-login user.',1;

  -- Static, same-owner references confer no direct rights on the delegate.
  -- Fail closed if the exact module/table/sequence ownership chain is different.
  DECLARE @objects094 table(object_id int NULL);
  INSERT @objects094 VALUES
    (OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P')),
    (OBJECT_ID(N'settings.reserve_catalog_erp_owner_attempt',N'P')),
    (OBJECT_ID(N'settings.publish_catalog_erp_owner',N'P')),
    (OBJECT_ID(N'settings.fail_catalog_erp_owner_attempt',N'P')),
    (OBJECT_ID(N'settings.catalog_source_bindings',N'U')),
    (OBJECT_ID(N'settings.external_database_connections',N'U')),
    (OBJECT_ID(N'settings.catalog_match_key_registry',N'U')),
    (OBJECT_ID(N'settings.catalog_source_refresh_jobs',N'U')),
    (OBJECT_ID(N'settings.catalog_source_refresh_attempts',N'U')),
    (OBJECT_ID(N'settings.catalog_customer_attempt_sequence',N'SO')),
    (OBJECT_ID(N'settings.catalog_customer_revision_heads',N'U')),
    (OBJECT_ID(N'settings.catalog_source_head_events',N'U')),
    (OBJECT_ID(N'core.catalog_customer_ids',N'U')),
    (OBJECT_ID(N'core.catalog_customer_source_revisions',N'U')),
    (OBJECT_ID(N'core.catalog_customer_revision_rows',N'U')),
    (OBJECT_ID(N'audit.audit_logs',N'U'));
  IF EXISTS(SELECT 1 FROM @objects094 expected LEFT JOIN sys.objects o ON o.object_id=expected.object_id
      LEFT JOIN sys.schemas s ON s.schema_id=o.schema_id
      WHERE o.object_id IS NULL OR COALESCE(o.principal_id,s.principal_id,-1)<>@dbo094)
    OR EXISTS(SELECT 1 FROM sys.database_permissions WHERE class=1 AND major_id IN (
      OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P'),
      OBJECT_ID(N'settings.reserve_catalog_erp_owner_attempt',N'P'),
      OBJECT_ID(N'settings.publish_catalog_erp_owner',N'P'),
      OBJECT_ID(N'settings.fail_catalog_erp_owner_attempt',N'P')))
    THROW 59403,N'The ERP static ownership chain is incomplete or has explicit grants.',1;

  DECLARE @dispatch int=OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P');
  IF NOT EXISTS(SELECT 1 FROM sys.sql_modules WHERE object_id=@dispatch
    AND execute_as_principal_id=@delegate094 AND uses_native_compilation=0
    AND uses_ansi_nulls=1 AND uses_quoted_identifier=1 AND definition IS NOT NULL)
    OR EXISTS(SELECT 1 FROM sys.crypt_properties WHERE class=1 AND major_id=@dispatch)
    THROW 59403,N'Unexpected ERP dispatch module.',1;

  DECLARE @helperSql nvarchar(max)=N'CREATE OR ALTER PROCEDURE settings.index_catalog_erp_sealed_revision @revisionKey bigint
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  -- Called by 065 after sealing, or by an owner backfilling one revision
  -- per transaction under the same publication lock.
  IF @@TRANCOUNT=0 OR (USER_NAME()<>N''portal_catalog_erp_owner_delegate'' AND ISNULL(IS_ROLEMEMBER(N''db_owner''),0)<>1)
    THROW 59404,N''ERP index authorization unavailable.'',1;
  DECLARE @sourceKey bigint,@matchKeyVersion smallint,@bindingVersion binary(8),@profileVersion binary(8),
    @environment varchar(10);
  SELECT @sourceKey=r.catalog_source_key,@matchKeyVersion=r.match_key_version,
    @bindingVersion=r.binding_version,@profileVersion=r.profile_version,@environment=b.portal_environment
  FROM core.catalog_customer_source_revisions r
  JOIN settings.catalog_source_bindings b ON b.catalog_source_key=r.catalog_source_key
  WHERE r.revision_key=@revisionKey AND r.source_role=''erp-customers'' AND r.sealed_at IS NOT NULL;
  IF @sourceKey IS NULL OR ISNULL(APPLOCK_MODE(N''public'',N''portal-sag:catalog-customer-publication:''+@environment,
    N''Transaction''),N''NoLock'')<>N''Exclusive''
    THROW 59404,N''ERP index authorization unavailable.'',1;
  IF EXISTS(SELECT 1 FROM core.catalog_erp_indexed_revisions WHERE revision_key=@revisionKey) RETURN;

  -- Union of all protected identities, including conflicts within one
  -- revision. The extrema are sufficient to detect every ambiguity.
  DECLARE @tokens table(issuer char(2) COLLATE Latin1_General_100_BIN2 NOT NULL,
    document_type varchar(32) COLLATE Latin1_General_100_BIN2 NOT NULL,
    document_number_token binary(32) NOT NULL,min_customer bigint NOT NULL,max_customer bigint NOT NULL,
    PRIMARY KEY(issuer,document_type,document_number_token));
  INSERT @tokens
  SELECT issuer,document_type,document_number_token,MIN(catalog_customer_key),MAX(catalog_customer_key)
  FROM core.catalog_customer_revision_rows WHERE revision_key=@revisionKey AND document_number_token IS NOT NULL
  GROUP BY issuer,document_type,document_number_token;

  UPDATE m SET min_customer=CASE WHEN t.min_customer<m.min_customer THEN t.min_customer ELSE m.min_customer END,
    max_customer=CASE WHEN t.max_customer>m.max_customer THEN t.max_customer ELSE m.max_customer END
  FROM core.catalog_erp_identity_index m JOIN @tokens t ON t.issuer=m.issuer
    AND t.document_type=m.document_type AND t.document_number_token=m.document_number_token
  WHERE m.catalog_source_key=@sourceKey AND m.match_key_version=@matchKeyVersion
    AND (t.min_customer<m.min_customer OR t.max_customer>m.max_customer);
  INSERT core.catalog_erp_identity_index(catalog_source_key,match_key_version,issuer,document_type,
    document_number_token,min_customer,max_customer)
  SELECT @sourceKey,@matchKeyVersion,t.issuer,t.document_type,t.document_number_token,t.min_customer,t.max_customer
  FROM @tokens t WHERE NOT EXISTS(SELECT 1 FROM core.catalog_erp_identity_index m
    WHERE m.catalog_source_key=@sourceKey AND m.match_key_version=@matchKeyVersion
      AND t.issuer=m.issuer AND t.document_type=m.document_type AND t.document_number_token=m.document_number_token);

  -- Backfill may visit old revisions after newer publications. Keep the
  -- maximum revision key, even if the latest row has a protected token.
  UPDATE m SET revision_key=@revisionKey,catalog_customer_key=rr.catalog_customer_key,
    has_token=CASE WHEN rr.document_number_token IS NULL THEN 0 ELSE 1 END
  FROM core.catalog_erp_record_index m JOIN core.catalog_customer_revision_rows rr
    ON rr.revision_key=@revisionKey AND rr.source_record_id=m.source_record_id
  WHERE m.catalog_source_key=@sourceKey AND m.binding_version=@bindingVersion
    AND m.profile_version=@profileVersion AND m.match_key_version=@matchKeyVersion AND m.revision_key<@revisionKey;
  INSERT core.catalog_erp_record_index(catalog_source_key,binding_version,profile_version,match_key_version,
    source_record_id,revision_key,catalog_customer_key,has_token)
  SELECT @sourceKey,@bindingVersion,@profileVersion,@matchKeyVersion,rr.source_record_id,
    @revisionKey,rr.catalog_customer_key,CASE WHEN rr.document_number_token IS NULL THEN 0 ELSE 1 END
  FROM core.catalog_customer_revision_rows rr WHERE rr.revision_key=@revisionKey
    AND NOT EXISTS(SELECT 1 FROM core.catalog_erp_record_index m
      WHERE m.catalog_source_key=@sourceKey AND m.binding_version=@bindingVersion
        AND m.profile_version=@profileVersion AND m.match_key_version=@matchKeyVersion
        AND m.source_record_id=rr.source_record_id);

  INSERT core.catalog_erp_indexed_revisions(revision_key) VALUES(@revisionKey);
END;';
  -- Only new, empty tables are indexed. SQL Server Standard would block
  -- existing writers during an offline index build on revision_rows.
  DECLARE @identity int=OBJECT_ID(N'core.catalog_erp_identity_index',N'U'),
    @records int=OBJECT_ID(N'core.catalog_erp_record_index',N'U'),
    @coverage int=OBJECT_ID(N'core.catalog_erp_indexed_revisions',N'U'),
    @helper int=OBJECT_ID(N'settings.index_catalog_erp_sealed_revision',N'P');
  IF @identity IS NULL AND @records IS NULL AND @coverage IS NULL AND @helper IS NULL
  BEGIN
    CREATE TABLE core.catalog_erp_identity_index(
      catalog_source_key bigint NOT NULL,match_key_version smallint NOT NULL,
      issuer char(2) COLLATE Latin1_General_100_BIN2 NOT NULL,
      document_type varchar(32) COLLATE Latin1_General_100_BIN2 NOT NULL,
      document_number_token binary(32) NOT NULL,min_customer bigint NOT NULL,max_customer bigint NOT NULL,
      CONSTRAINT PK_catalog_erp_identity_index PRIMARY KEY CLUSTERED
        (match_key_version,issuer,document_type,document_number_token,catalog_source_key),
      CONSTRAINT CK_catalog_erp_identity_index_range CHECK(min_customer<=max_customer));
    CREATE TABLE core.catalog_erp_record_index(
      catalog_source_key bigint NOT NULL,binding_version binary(8) NOT NULL,profile_version binary(8) NOT NULL,
      match_key_version smallint NOT NULL,source_record_id int NOT NULL,revision_key bigint NOT NULL,
      catalog_customer_key bigint NOT NULL,has_token bit NOT NULL,
      CONSTRAINT PK_catalog_erp_record_index PRIMARY KEY CLUSTERED
        (catalog_source_key,binding_version,profile_version,match_key_version,source_record_id));
    CREATE TABLE core.catalog_erp_indexed_revisions(
      revision_key bigint NOT NULL CONSTRAINT PK_catalog_erp_indexed_revisions PRIMARY KEY CLUSTERED);

    -- Both roles inherit DML on core from 007. Restrict only the new
    -- internal projections. The fixed owner chain needs no grants.
    DENY SELECT,INSERT,UPDATE,DELETE ON OBJECT::core.catalog_erp_identity_index TO portal_runtime,portal_migrator;
    DENY SELECT,INSERT,UPDATE,DELETE ON OBJECT::core.catalog_erp_record_index TO portal_runtime,portal_migrator;
    DENY SELECT,INSERT,UPDATE,DELETE ON OBJECT::core.catalog_erp_indexed_revisions TO portal_runtime,portal_migrator;

    EXEC sys.sp_executesql @helperSql;
    SET @identity=OBJECT_ID(N'core.catalog_erp_identity_index',N'U');
    SET @records=OBJECT_ID(N'core.catalog_erp_record_index',N'U');
    SET @coverage=OBJECT_ID(N'core.catalog_erp_indexed_revisions',N'U');
    SET @helper=OBJECT_ID(N'settings.index_catalog_erp_sealed_revision',N'P');
  END;
  IF @identity IS NULL OR @records IS NULL OR @coverage IS NULL OR @helper IS NULL
    OR EXISTS(SELECT 1 FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id
      WHERE o.object_id IN (@identity,@records,@coverage,@helper)
        AND COALESCE(o.principal_id,s.principal_id,-1)<>@dbo094)
    OR EXISTS(SELECT 1 FROM sys.database_permissions WHERE class=1 AND major_id IN (@identity,@records,@coverage,@helper)
      AND (state<>'D' OR major_id=@helper))
    OR (SELECT COUNT(*) FROM sys.database_permissions WHERE class=1 AND major_id IN (@identity,@records,@coverage)
      AND grantee_principal_id IN (DATABASE_PRINCIPAL_ID(N'portal_runtime'),DATABASE_PRINCIPAL_ID(N'portal_migrator'))
      AND state='D' AND permission_name IN ('SELECT','INSERT','UPDATE','DELETE'))<>24
    OR NOT EXISTS(SELECT 1 FROM sys.sql_modules WHERE object_id=@helper AND execute_as_principal_id IS NULL)
    OR EXISTS(SELECT 1 FROM sys.crypt_properties WHERE class=1 AND major_id=@helper)
    OR EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id IN (@identity,@records,@coverage))
    OR (SELECT COUNT(*) FROM sys.indexes WHERE object_id IN (@identity,@records,@coverage)
      AND is_primary_key=1 AND is_disabled=0 AND type=1)<>3
    THROW 59403,N'Unexpected ERP index objects or permissions.',1;

  DECLARE @helperDefinition nvarchar(max)=REPLACE(OBJECT_DEFINITION(@helper),NCHAR(13),N'');
  SELECT @helperDefinition=STUFF(@helperDefinition,1,LEN(prefix),N'CREATE OR ALTER PROCEDURE settings.index_catalog_erp_sealed_revision')
  FROM (VALUES
    (N'CREATE   PROCEDURE settings.index_catalog_erp_sealed_revision'),
    (N'CREATE PROCEDURE settings.index_catalog_erp_sealed_revision'),
    (N'ALTER PROCEDURE settings.index_catalog_erp_sealed_revision')
  ) AS header(prefix) WHERE LEFT(@helperDefinition,LEN(prefix)) COLLATE Latin1_General_100_BIN2=prefix;
  IF @helperDefinition IS NULL OR HASHBYTES('SHA2_256',@helperDefinition)<>HASHBYTES('SHA2_256',REPLACE(@helperSql,NCHAR(13),N''))
    THROW 59403,N'Unexpected ERP index module.',1;

  -- Normalize only the SQL Server 2019 persisted header and line endings,
  -- as in 084. Reject any other dispatch body before executing a rewrite.
  DECLARE @name nvarchar(256)=N'settings.catalog_erp_owner_dispatch_internal',
    @definition nvarchar(max)=OBJECT_DEFINITION(@dispatch),@prefix nvarchar(300);
  SELECT @prefix=prefix FROM (VALUES
    (N'CREATE   PROCEDURE '+@name),(N'CREATE PROCEDURE '+@name),
    (N'ALTER PROCEDURE '+@name),(N'CREATE OR ALTER PROCEDURE '+@name)
  ) AS header(prefix) WHERE LEFT(@definition,LEN(prefix)) COLLATE Latin1_General_100_BIN2=prefix;
  IF @prefix IS NULL THROW 59403,N'Unexpected ERP dispatch header.',1;
  SET @definition=REPLACE(STUFF(@definition,1,LEN(@prefix),N'CREATE OR ALTER PROCEDURE '+@name),NCHAR(13),N'');
  DECLARE @baseline binary(32)=0x45619D9C3C50CAC64A874C37D3BF6C0CDE5A45976C78D3E2496D8190C4E56C2F,
    @patched binary(32)=0x9E750163F01864E95E0BCEFD638DCB6A4B05EFFC30A909B8BF049545224C44CF;
  IF HASHBYTES('SHA2_256',@definition)=@baseline
  BEGIN
    DECLARE @oldMatch nvarchar(max)=N'        DECLARE @erpMatches table(source_record_id int NOT NULL PRIMARY KEY,min_customer bigint NULL,max_customer bigint NULL);
        INSERT @erpMatches(source_record_id,min_customer,max_customer)
        SELECT i.source_record_id,MIN(rr.catalog_customer_key),MAX(rr.catalog_customer_key)
        FROM @erpInput i
        JOIN core.catalog_customer_revision_rows rr ON rr.source_role=''erp-customers''
          AND rr.issuer=CONVERT(char(2),i.issuer) COLLATE Latin1_General_100_BIN2
          AND rr.document_type=CONVERT(varchar(32),i.document_type) COLLATE Latin1_General_100_BIN2
          AND rr.document_number_token=i.token
        JOIN core.catalog_customer_source_revisions r ON r.revision_key=rr.revision_key
          AND r.match_key_version=@matchKeyVersion AND r.sealed_at IS NOT NULL
        JOIN settings.catalog_source_bindings b ON b.catalog_source_key=r.catalog_source_key
          AND b.portal_environment COLLATE Latin1_General_100_BIN2=@environment COLLATE Latin1_General_100_BIN2
          AND DATALENGTH(b.portal_environment)=DATALENGTH(@environment)
        GROUP BY i.source_record_id;
        IF EXISTS(SELECT 1 FROM @erpMatches WHERE min_customer<>max_customer)
          THROW 56507,N''ERP protected identity requires reconciliation.'',1;
        UPDATE i SET catalog_customer_key=m.min_customer
          FROM @erpInput i JOIN @erpMatches m ON m.source_record_id=i.source_record_id;

        ;WITH history AS (
          SELECT rr.source_record_id,rr.catalog_customer_key,rr.document_number_token,
            ROW_NUMBER() OVER(PARTITION BY rr.source_record_id ORDER BY r.revision_key DESC) AS position
          FROM core.catalog_customer_revision_rows rr
          JOIN core.catalog_customer_source_revisions r ON r.revision_key=rr.revision_key
          JOIN @erpInput i ON i.source_record_id=rr.source_record_id AND i.token IS NULL AND i.catalog_customer_key IS NULL
          WHERE r.catalog_source_key=@sourceKey AND r.binding_version=@bindingVersion AND r.profile_version=@profileVersion
            AND r.match_key_version=@matchKeyVersion AND r.sealed_at IS NOT NULL)
        UPDATE i SET catalog_customer_key=h.catalog_customer_key
          FROM @erpInput i JOIN history h ON h.source_record_id=i.source_record_id
          WHERE h.position=1 AND h.document_number_token IS NULL;';
    DECLARE @newMatch nvarchar(max)=N'        -- Online reads continue to use the eligible head. Identity matching
        -- needs ALL sealed evidence, including retired sources and old heads.
        -- The marker is written last, atomically with both projections.
        DECLARE @pending table(revision_key bigint NOT NULL PRIMARY KEY,
          catalog_source_key bigint NOT NULL,binding_version binary(8) NOT NULL,profile_version binary(8) NOT NULL);
        INSERT @pending
        SELECT r.revision_key,r.catalog_source_key,r.binding_version,r.profile_version
        FROM core.catalog_customer_source_revisions r
        JOIN settings.catalog_source_bindings b ON b.catalog_source_key=r.catalog_source_key
        WHERE r.source_role=''erp-customers'' AND r.match_key_version=@matchKeyVersion AND r.sealed_at IS NOT NULL
          AND b.portal_environment COLLATE Latin1_General_100_BIN2=@environment COLLATE Latin1_General_100_BIN2
          AND DATALENGTH(b.portal_environment)=DATALENGTH(@environment)
          AND NOT EXISTS(SELECT 1 FROM core.catalog_erp_indexed_revisions done WHERE done.revision_key=r.revision_key);

        DECLARE @erpMatches table(source_record_id int NOT NULL PRIMARY KEY,min_customer bigint NOT NULL,max_customer bigint NOT NULL);
        ;WITH candidates AS (
          SELECT i.source_record_id,m.min_customer,m.max_customer
          FROM @erpInput i
          JOIN core.catalog_erp_identity_index m ON m.match_key_version=@matchKeyVersion
            AND m.issuer=CONVERT(char(2),i.issuer) COLLATE Latin1_General_100_BIN2
            AND m.document_type=CONVERT(varchar(32),i.document_type) COLLATE Latin1_General_100_BIN2
            AND m.document_number_token=i.token
          JOIN settings.catalog_source_bindings b ON b.catalog_source_key=m.catalog_source_key
            AND b.portal_environment COLLATE Latin1_General_100_BIN2=@environment COLLATE Latin1_General_100_BIN2
            AND DATALENGTH(b.portal_environment)=DATALENGTH(@environment)
          UNION ALL
          SELECT i.source_record_id,rr.catalog_customer_key,rr.catalog_customer_key
          FROM @pending p
          JOIN core.catalog_customer_revision_rows rr ON rr.revision_key=p.revision_key AND rr.source_role=''erp-customers''
          JOIN @erpInput i ON rr.issuer=CONVERT(char(2),i.issuer) COLLATE Latin1_General_100_BIN2
            AND rr.document_type=CONVERT(varchar(32),i.document_type) COLLATE Latin1_General_100_BIN2
            AND rr.document_number_token=i.token
        )
        INSERT @erpMatches(source_record_id,min_customer,max_customer)
        SELECT source_record_id,MIN(min_customer),MAX(max_customer)
        FROM candidates GROUP BY source_record_id OPTION(RECOMPILE);
        IF EXISTS(SELECT 1 FROM @erpMatches WHERE min_customer<>max_customer)
          THROW 56507,N''ERP protected identity requires reconciliation.'',1;
        UPDATE i SET catalog_customer_key=m.min_customer
          FROM @erpInput i JOIN @erpMatches m ON m.source_record_id=i.source_record_id;

        -- A later protected record prevents reuse of an earlier unprotected
        -- identity. Choose the latest appearance BEFORE testing for a token.
        ;WITH appearances AS (
          SELECT i.source_record_id,m.revision_key,m.catalog_customer_key,m.has_token
          FROM @erpInput i
          JOIN core.catalog_erp_record_index m ON m.source_record_id=i.source_record_id
            AND m.catalog_source_key=@sourceKey AND m.binding_version=@bindingVersion
            AND m.profile_version=@profileVersion AND m.match_key_version=@matchKeyVersion
          WHERE i.token IS NULL
          UNION ALL
          SELECT i.source_record_id,rr.revision_key,rr.catalog_customer_key,
            CONVERT(bit,CASE WHEN rr.document_number_token IS NULL THEN 0 ELSE 1 END)
          FROM @pending p
          JOIN core.catalog_customer_revision_rows rr ON rr.revision_key=p.revision_key
          JOIN @erpInput i ON i.source_record_id=rr.source_record_id AND i.token IS NULL
          WHERE p.catalog_source_key=@sourceKey AND p.binding_version=@bindingVersion AND p.profile_version=@profileVersion
        ), history AS (
          SELECT source_record_id,catalog_customer_key,has_token,
            ROW_NUMBER() OVER(PARTITION BY source_record_id ORDER BY revision_key DESC) AS position
          FROM appearances)
        UPDATE i SET catalog_customer_key=h.catalog_customer_key
          FROM @erpInput i JOIN history h ON h.source_record_id=i.source_record_id
          WHERE h.position=1 AND h.has_token=0 OPTION(RECOMPILE);';
    DECLARE @oldSeal nvarchar(max)=N'        UPDATE core.catalog_customer_source_revisions SET sealed_at=@now WHERE revision_key=@revisionKey;';
    DECLARE @newSeal nvarchar(max)=N'        UPDATE core.catalog_customer_source_revisions SET sealed_at=@now WHERE revision_key=@revisionKey;
        EXEC settings.index_catalog_erp_sealed_revision @revisionKey=@revisionKey;';
    SET @definition=REPLACE(REPLACE(@definition COLLATE Latin1_General_100_BIN2,
      REPLACE(@oldMatch,NCHAR(13),N''),REPLACE(@newMatch,NCHAR(13),N'')),
      REPLACE(@oldSeal,NCHAR(13),N''),REPLACE(@newSeal,NCHAR(13),N''));
    IF HASHBYTES('SHA2_256',@definition)<>@patched
      THROW 59405,N'Unexpected ERP identity rewrite.',1;
    EXEC sys.sp_executesql @definition;
  END
  ELSE IF HASHBYTES('SHA2_256',@definition)<>@patched
    THROW 59405,N'Unexpected ERP dispatch baseline.',1;

  IF @owns094=1 COMMIT TRANSACTION;
  SET LOCK_TIMEOUT @previousLockTimeout;
END TRY
BEGIN CATCH
  IF @owns094=1 AND XACT_STATE()<>0 ROLLBACK TRANSACTION;
  SET LOCK_TIMEOUT @previousLockTimeout;
  THROW;
END CATCH;
