/* Lectura de metadatos de publicación ERP. Ejecutar con una sesión autorizada
   de lectura en PortalSAGWeb-TEST o PortalSAGWeb. Sin DDL, cambios de datos,
   consultas externas, lecturas de documentos ni salida de identificadores.

   Repetir con la misma ventana UTC y los mismos límites. Completar el hito
   solo si se documentó la primera cobertura completa y se mantuvo el 094.
   No atribuir al RPC la duración entre eventos. Incluye trabajo externo,
   esperas y reintentos. El sello precede a la actualización del índice.
   Para cronometrar el RPC usar la telemetría de la etapa publish del API. */
SET NOCOUNT ON;
DECLARE @now datetime2(3)=SYSUTCDATETIME(), @coverageUtc datetime2(3)=NULL,
  @hours int=48, @jobsPerSource int=120, @priorTimeout int=@@LOCK_TIMEOUT;
DECLARE @start datetime2(3)=DATEADD(hour,-@hours,@now),
  @environment varchar(10)=CASE CONVERT(varbinary(256),DB_NAME())
    WHEN CONVERT(varbinary(256),N'PortalSAGWeb-TEST') THEN 'qa'
    WHEN CONVERT(varbinary(256),N'PortalSAGWeb') THEN 'production' END;
IF @environment IS NULL OR @@TRANCOUNT<>0 OR (@@OPTIONS & 2)<>0
  OR @hours NOT BETWEEN 1 AND 168 OR @jobsPerSource NOT BETWEEN 1 AND 200
  OR CONVERT(int,SERVERPROPERTY(N'ProductMajorVersion'))<>15
  OR NOT EXISTS(SELECT 1 FROM sys.databases WHERE database_id=DB_ID() AND compatibility_level=150)
  THROW 59430,N'Unexpected ERP measurement target or limits.',1;

SET LOCK_TIMEOUT 1000;
BEGIN TRY
  DECLARE @installed datetime2(3),@publisher varchar(3),@module nvarchar(max),@prefix nvarchar(40);
  SELECT @installed=applied_at FROM migration.schema_migrations
  WHERE migration_version='094' AND succeeded=1 AND script_name=N'094_catalog_erp_identity_index.sql'
    AND script_sha256=0xb08fd46a6c2cb6058f351dab872c045887af200c0675e798f5e584ebc8410913;
  IF (@installed IS NULL AND EXISTS(SELECT 1 FROM migration.schema_migrations WHERE migration_version='094'))
    OR (@coverageUtc IS NOT NULL AND (@installed IS NULL OR @coverageUtc<@installed OR @coverageUtc>@now))
    THROW 59431,N'Unexpected installation or coverage time.',1;

  -- Normalizar únicamente las cabeceras que SQL Server 2019 almacena.
  SET @module=REPLACE(OBJECT_DEFINITION(OBJECT_ID(N'settings.catalog_erp_owner_dispatch_internal',N'P')),NCHAR(13),N'');
  SELECT @prefix=prefix FROM (VALUES(N'CREATE   PROCEDURE '),(N'CREATE PROCEDURE '),
    (N'ALTER PROCEDURE '),(N'CREATE OR ALTER PROCEDURE ')) h(prefix)
  WHERE LEFT(@module,LEN(prefix)+1) COLLATE Latin1_General_100_BIN2=prefix;
  SET @publisher=CASE HASHBYTES('SHA2_256',STUFF(@module,1,LEN(@prefix)+1,N'CREATE OR ALTER PROCEDURE '))
    WHEN 0x45619D9C3C50CAC64A874C37D3BF6C0CDE5A45976C78D3E2496D8190C4E56C2F THEN '065'
    WHEN 0x9E750163F01864E95E0BCEFD638DCB6A4B05EFFC30A909B8BF049545224C44CF THEN '094' END;
  IF @publisher IS NULL OR (@publisher='094' AND @installed IS NULL)
    THROW 59432,N'Unexpected ERP publisher body.',1;

  SELECT @environment AS entorno,@now AS corte_utc,@start AS desde_utc,@jobsPerSource AS max_trabajos_por_fuente,
    @publisher AS publicador_actual,@installed AS instalacion_094_utc,@coverageUtc AS cobertura_completa_utc;

  -- Cabeceras de ERP. Un fallo conserva la revisión anterior, pero su
  -- ordinal no acredita una nueva publicación ni una lectura vigente.
  SELECT COUNT_BIG(*) AS fuentes_activas,
    COUNT_BIG(CASE WHEN h.attempt_status='succeeded' AND h.attempt_ordinal=r.attempt_ordinal
      AND r.sealed_at<=@now AND r.verified_until>@now THEN 1 END) AS cabeceras_dentro_de_plazo,
    COUNT_BIG(CASE WHEN h.attempt_status='failed' THEN 1 END) AS ultimo_intento_fallido,
    COUNT_BIG(CASE WHEN r.verified_until<=@now THEN 1 END) AS revisiones_vencidas,
    COUNT_BIG(CASE WHEN h.revision_key IS NULL THEN 1 END) AS sin_revision,
    COUNT_BIG(CASE WHEN h.revision_key IS NOT NULL AND (r.sealed_at IS NULL OR r.sealed_at>h.attempted_at
      OR h.attempt_ordinal<r.attempt_ordinal OR (h.attempt_status='succeeded' AND h.attempt_ordinal<>r.attempt_ordinal))
      THEN 1 END) AS inconsistencias_cabecera
  FROM settings.catalog_source_bindings b
  LEFT JOIN settings.catalog_customer_revision_heads h ON h.catalog_source_key=b.catalog_source_key
  LEFT JOIN core.catalog_customer_source_revisions r ON r.revision_key=h.revision_key AND r.catalog_source_key=b.catalog_source_key
  WHERE b.portal_environment=@environment AND b.source_role='erp-customers' AND b.source_state='active';

  IF @installed IS NOT NULL
  BEGIN
    DECLARE @helper int=OBJECT_ID(N'settings.index_catalog_erp_sealed_revision',N'P');
    SET @module=REPLACE(OBJECT_DEFINITION(@helper),NCHAR(13),N'');
    SET @prefix=NULL;
    SELECT @prefix=prefix FROM (VALUES(N'CREATE   PROCEDURE '),(N'CREATE PROCEDURE '),
      (N'ALTER PROCEDURE '),(N'CREATE OR ALTER PROCEDURE ')) h(prefix)
    WHERE LEFT(@module,LEN(prefix)+1) COLLATE Latin1_General_100_BIN2=prefix;
    SELECT CASE WHEN HASHBYTES('SHA2_256',STUFF(@module,1,LEN(@prefix)+1,N'CREATE OR ALTER PROCEDURE '))
      =0x65560716D81F3F9931D80E3C62E8601F4B4A2338CF82C311FE8B6E7AED43411F THEN 1 ELSE 0 END AS helper_verificado,
      COUNT_BIG(CASE WHEN p.state='D' AND p.permission_name IN ('SELECT','INSERT','UPDATE','DELETE')
        AND p.grantee_principal_id IN (DATABASE_PRINCIPAL_ID(N'portal_runtime'),DATABASE_PRINCIPAL_ID(N'portal_migrator'))
        AND p.major_id<>@helper THEN 1 END) AS denegaciones_esperadas_24,
      COUNT_BIG(CASE WHEN p.state<>'D' OR p.major_id=@helper THEN 1 END) AS permisos_inesperados
    FROM sys.database_permissions p WHERE p.class=1 AND p.major_id IN (@helper,
      OBJECT_ID(N'core.catalog_erp_identity_index'),OBJECT_ID(N'core.catalog_erp_record_index'),
      OBJECT_ID(N'core.catalog_erp_indexed_revisions'));

    -- Solo metadatos de claves y restricciones, no DBCC ni recorridos de páginas.
    ;WITH expected AS (
      SELECT * FROM (VALUES
        (N'catalog_erp_identity_index',N'match_key_version,issuer,document_type,document_number_token,catalog_source_key'),
        (N'catalog_erp_record_index',N'catalog_source_key,binding_version,profile_version,match_key_version,source_record_id'),
        (N'catalog_erp_indexed_revisions',N'revision_key')
      ) v(table_name,key_order)
    )
    SELECT e.table_name AS proyeccion,CASE WHEN i.is_disabled=0 AND i.is_unique=1 AND i.type=1
      AND k.key_order=e.key_order THEN 1 ELSE 0 END AS clave_verificada,
      CASE WHEN e.table_name<>N'catalog_erp_identity_index' OR EXISTS(SELECT 1 FROM sys.check_constraints c
        WHERE c.parent_object_id=i.object_id AND c.name=N'CK_catalog_erp_identity_index_range'
          AND c.is_disabled=0 AND c.is_not_trusted=0) THEN 1 ELSE 0 END AS restriccion_verificada
    FROM expected e LEFT JOIN sys.indexes i
      ON i.object_id=OBJECT_ID(N'core.'+e.table_name,N'U') AND i.is_primary_key=1
    OUTER APPLY (SELECT STRING_AGG(CONVERT(nvarchar(max),c.name),N',') WITHIN GROUP(ORDER BY ic.key_ordinal) AS key_order
      FROM sys.index_columns ic JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0) k;

    -- Comparar únicamente cabeceras y marcas. expected_rows es el recuento
    -- declarado al sellar, sin sumar filas de catalog_customer_revision_rows.
    SELECT COUNT_BIG(*) AS selladas,COUNT_BIG(x.revision_key) AS cubiertas,
      COUNT_BIG(*)-COUNT_BIG(x.revision_key) AS pendientes,
      SUM(CONVERT(bigint,r.expected_rows)) AS filas_declaradas,
      SUM(CASE WHEN x.revision_key IS NULL THEN CONVERT(bigint,r.expected_rows) ELSE 0 END) AS filas_pendientes,
      COUNT_BIG(CASE WHEN r.observed_at>=@installed AND x.revision_key IS NULL THEN 1 END) AS nuevas_sin_marca,
      (SELECT COUNT_BIG(*) FROM core.catalog_erp_indexed_revisions m
        LEFT JOIN core.catalog_customer_source_revisions a ON a.revision_key=m.revision_key
        WHERE a.sealed_at IS NULL OR a.source_role<>'erp-customers') AS marcas_invalidas
    FROM core.catalog_customer_source_revisions r
    JOIN settings.catalog_source_bindings b ON b.catalog_source_key=r.catalog_source_key
    LEFT JOIN core.catalog_erp_indexed_revisions x ON x.revision_key=r.revision_key
    WHERE r.source_role='erp-customers' AND r.sealed_at IS NOT NULL AND b.portal_environment=@environment;

    -- Tres cabeceras como máximo, 64 filas por clave de revisión. Solo se
    -- compara la revisión y la clave interna de la proyección por registro.
    -- Los extremos históricos de identidad requieren una auditoría aparte.
    ;WITH sample AS (
      SELECT TOP (3) r.revision_key,r.catalog_source_key,r.binding_version,r.profile_version,r.match_key_version
      FROM settings.catalog_customer_revision_heads h
      JOIN core.catalog_customer_source_revisions r ON r.revision_key=h.revision_key
      JOIN core.catalog_erp_indexed_revisions x ON x.revision_key=r.revision_key
      JOIN settings.catalog_source_bindings b ON b.catalog_source_key=h.catalog_source_key
      WHERE b.portal_environment=@environment AND b.source_role='erp-customers' AND r.sealed_at IS NOT NULL
      ORDER BY r.revision_key DESC
    )
    SELECT COUNT_BIG(*) AS filas_muestreadas,COUNT_BIG(CASE WHEN m.revision_key IS NULL
      OR m.revision_key<>s.revision_key OR m.catalog_customer_key<>rr.catalog_customer_key THEN 1 END) AS diferencias_muestra
    FROM sample s CROSS APPLY (
      SELECT TOP (64) a.source_record_id,a.catalog_customer_key
      FROM core.catalog_customer_revision_rows a WITH (FORCESEEK)
      WHERE a.revision_key=s.revision_key ORDER BY a.source_record_id
    ) rr LEFT JOIN core.catalog_erp_record_index m WITH (FORCESEEK)
      ON m.catalog_source_key=s.catalog_source_key AND m.binding_version=s.binding_version
      AND m.profile_version=s.profile_version AND m.match_key_version=s.match_key_version
      AND m.source_record_id=rr.source_record_id;
  END;

  -- Cada trabajo tiene como máximo 5 intentos. La búsqueda comienza en
  -- IX_catalog_source_refresh_jobs_latest y utiliza el índice único de eventos.
  -- La cohorte es un ordinal local de esta captura, nunca un ID de fuente.
  ;WITH recent AS (
    SELECT j.job_key,j.catalog_source_key,j.binding_version,j.profile_version,j.match_key_version,
      DENSE_RANK() OVER (ORDER BY j.catalog_source_key,j.binding_version,j.profile_version,j.match_key_version) AS cohort
    FROM settings.catalog_source_bindings b CROSS APPLY (
      SELECT TOP (@jobsPerSource) q.job_key,q.catalog_source_key,q.binding_version,q.profile_version,q.match_key_version
      FROM settings.catalog_source_refresh_jobs q WITH (INDEX(IX_catalog_source_refresh_jobs_latest),FORCESEEK)
      WHERE q.catalog_source_key=b.catalog_source_key AND q.portal_environment=@environment
      ORDER BY q.job_key DESC
    ) j WHERE b.portal_environment=@environment AND b.source_role='erp-customers'
  ), attempts AS (
    SELECT j.cohort,c.attempt_no,c.occurred_at AS claimed,p.occurred_at AS reserved,
      t.occurred_at AS finished,t.event_kind AS outcome,r.expected_rows,r.sealed_at,
      CASE WHEN t.event_kind='succeeded' AND (r.revision_key IS NULL OR r.sealed_at IS NULL
        OR r.observed_at<>p.occurred_at OR r.sealed_at>t.occurred_at OR r.verified_until<=t.occurred_at
        OR r.catalog_source_key<>j.catalog_source_key OR r.binding_version<>j.binding_version
        OR r.profile_version<>j.profile_version OR r.match_key_version<>j.match_key_version
        OR t.attempt_ordinal<>p.attempt_ordinal OR t.attempt_ordinal IS NULL OR p.attempt_ordinal IS NULL)
        THEN 1 ELSE 0 END AS inconsistent
    FROM recent j
    JOIN settings.catalog_source_refresh_attempts c WITH (FORCESEEK)
      ON c.job_key=j.job_key AND c.event_kind='claimed' AND c.occurred_at BETWEEN @start AND @now
    LEFT JOIN settings.catalog_source_refresh_attempts p WITH (FORCESEEK)
      ON p.job_key=c.job_key AND p.attempt_no=c.attempt_no AND p.event_kind='reserved' AND p.occurred_at<=@now
    LEFT JOIN settings.catalog_source_refresh_attempts t WITH (FORCESEEK)
      ON t.job_key=c.job_key AND t.attempt_no=c.attempt_no AND t.event_kind IN ('succeeded','superseded','failed','retry','expired','stale')
      AND t.occurred_at<=@now
    LEFT JOIN core.catalog_customer_source_revisions r ON r.attempt_ordinal=p.attempt_ordinal AND r.source_role='erp-customers'
  ), observations AS (
    SELECT cohort,attempt_no,claimed,reserved,finished,COALESCE(outcome,'pending') AS outcome,expected_rows,
      CASE WHEN finished IS NULL THEN 'pendiente'
        WHEN @installed IS NULL OR finished<@installed THEN 'antes_094'
        WHEN claimed<@installed THEN 'cruce_094'
        WHEN @publisher='065' THEN 'reversion_o_transicion'
        WHEN @coverageUtc IS NULL THEN '094_sin_hito'
        WHEN finished<@coverageUtc THEN 'durante_carga'
        WHEN claimed<@coverageUtc THEN 'cruce_cobertura'
        ELSE 'despues_cobertura' END AS phase,
      CASE WHEN claimed>reserved OR reserved>finished OR claimed>finished OR sealed_at<reserved THEN 1
        ELSE inconsistent END AS inconsistent,
      DATEDIFF_BIG(millisecond,claimed,finished) AS claim_ms,
      DATEDIFF_BIG(millisecond,reserved,finished) AS reserved_ms,
      DATEDIFF_BIG(millisecond,reserved,sealed_at) AS seal_ms,
      DATEDIFF_BIG(millisecond,sealed_at,finished) AS final_ms
    FROM attempts
  ), metrics AS (
    SELECT *,
      COUNT(*) OVER (PARTITION BY cohort,phase,outcome,expected_rows,inconsistent) AS samples,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY reserved_ms)
        OVER (PARTITION BY cohort,phase,outcome,expected_rows,inconsistent) AS p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY reserved_ms)
        OVER (PARTITION BY cohort,phase,outcome,expected_rows,inconsistent) AS p95,
      COUNT(reserved_ms) OVER (PARTITION BY cohort,phase,outcome,expected_rows,inconsistent) AS measured
    FROM observations
  )
  SELECT TOP (500) cohort AS grupo,phase AS fase,attempt_no AS intento,claimed AS inicio_utc,
    outcome AS resultado,expected_rows AS filas_declaradas,inconsistent AS inconsistente,
    claim_ms AS intento_ms,reserved_ms AS reserva_a_terminal_ms,seal_ms AS reserva_a_sello_ms,
    final_ms AS sello_a_terminal_ms,samples AS intentos_grupo,measured AS duraciones_grupo,
    CASE WHEN inconsistent=0 AND measured>=100 THEN CONVERT(bigint,ROUND(p50,0)) END AS p50_reserva_ms,
    CASE WHEN inconsistent=0 AND measured>=100 THEN CONVERT(bigint,ROUND(p95,0)) END AS p95_reserva_ms
  FROM metrics ORDER BY claimed DESC,cohort,attempt_no OPTION (RECOMPILE,MAXDOP 1);
  SET LOCK_TIMEOUT @priorTimeout;
END TRY
BEGIN CATCH
  SET LOCK_TIMEOUT @priorTimeout;
  THROW;
END CATCH;
