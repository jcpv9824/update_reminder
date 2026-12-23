SET NOCOUNT ON;
IF DB_NAME()<>N'PortalSAGWeb-TEST' THROW 51000,'QA only',1;
DECLARE @fixtureNow datetime2=DATEADD(hour,-1,SYSUTCDATETIME());
DECLARE @users table(user_key bigint,active bit,source_id nvarchar(150));
INSERT @users VALUES(1,1,N'fixture');
DECLARE @roles table(role_id nvarchar(32),active bit,protected_role bit);
DECLARE @user_roles table(user_key bigint, role_id nvarchar(32));
DECLARE @catalog_source_readers table(user_key bigint,catalog_source_key bigint,revoked_at datetime2);
IF @scenario<>'revoked' INSERT @catalog_source_readers VALUES(1,1,NULL);
DECLARE @external_database_connections table(external_database_connection_key bigint,database_name varchar(30),active bit,status varchar(10),encrypt_connection bit,password_configured bit,row_version bigint);
INSERT @external_database_connections VALUES(1,'ERP',1,'active',1,1,1),(2,'SAG',1,'active',1,1,1);
DECLARE @catalog_source_bindings table(catalog_source_key bigint,source_id uniqueidentifier,display_name varchar(25),external_database_connection_key bigint,source_state varchar(10),portal_environment varchar(10),source_role varchar(15),validated_at datetime2,validated_profile_version bigint,row_version bigint,contract_version varchar(16));
INSERT @catalog_source_bindings VALUES(1,'00000000-0000-4000-8000-000000000001','ERP',1,'active','qa','erp-customers',@fixtureNow,1,1,'erp_v1'),(2,'00000000-0000-4000-8000-000000000002','SAG',2,'active','qa','sag-admin',@fixtureNow,1,1,'sag_admin_v2');
DECLARE @catalog_customer_revision_heads table(catalog_source_key bigint,revision_key bigint,attempt_status varchar(18),attempt_ordinal bigint,attempted_at datetime2);
INSERT @catalog_customer_revision_heads VALUES(1,1,IIF(@scenario='failed','failed','succeeded'),IIF(@scenario='failed',2,1),DATEADD(minute,-2,SYSUTCDATETIME())),(2,2,'succeeded',1,@fixtureNow);
DECLARE @catalog_customer_source_revisions table(catalog_source_key bigint,revision_key bigint,source_role varchar(15),attempt_ordinal bigint,binding_version bigint,profile_version bigint,match_key_version int,sealed_at datetime2, observed_at datetime2,verified_until datetime2,expected_rows int,expected_scopes int,has_sag_inventory_evidence bit,expected_sag_company_rows int);
INSERT @catalog_customer_source_revisions VALUES(1,1,'erp-customers',1,1,IIF(@scenario='changed',2,1),1,@fixtureNow,@fixtureNow,DATEADD(minute,IIF(@scenario='normal',120,30),@fixtureNow),1,0,0,0),(2,2,'sag-admin',1,1,1,1,@fixtureNow,@fixtureNow,DATEADD(hour,3,@fixtureNow),1,0,1,1);
IF @scenario IN ('expired','too_old')
  UPDATE @catalog_customer_source_revisions
  SET observed_at=DATEADD(minute,IIF(@scenario='expired',-1439,-1441),SYSUTCDATETIME()),
      verified_until=DATEADD(hour,-23,SYSUTCDATETIME())
  WHERE catalog_source_key=1;
DECLARE @catalog_customer_revision_rows table(revision_key bigint,source_role varchar(15),source_record_id int,catalog_customer_key bigint,issuer varchar(2),document_type varchar(32),document_number_token binary(32),official_name nvarchar(100),active_code char);
INSERT @catalog_customer_revision_rows VALUES(1,'erp-customers',1,1,'CO','NIT',0x01,'Prueba', 'S'),(2,'sag-admin',1,NULL,'CO','NIT',0x01,NULL,NULL);
DECLARE @catalog_customer_ids table(catalog_customer_key bigint,customer_id uniqueidentifier);
INSERT @catalog_customer_ids VALUES(1,'00000000-0000-4000-8000-000000000003');
DECLARE @catalog_customer_revision_scopes table(revision_key bigint,issuer varchar(2),document_type varchar(32));
DECLARE @catalog_sag_customer_directory_rows table(revision_key bigint,source_record_id int,normalized_nit_token binary(32),display_name nvarchar(100));
INSERT @catalog_sag_customer_directory_rows VALUES(2,1,NULL,N'Prueba');
DECLARE @catalog_sag_revision_evidence table(revision_key bigint,source_record_id int,domain_candidate varchar(80),environment_kind varchar(10),license_codes varchar(20));
INSERT @catalog_sag_revision_evidence VALUES(2,1,'prueba.example','test','A');
DECLARE @catalog_sag_company_revision_rows table(revision_key bigint,customer_record_id int,company_record_id int,is_available bit);
INSERT @catalog_sag_company_revision_rows VALUES(2,1,1,1);
DECLARE @catalog_sag_company_database_names table(revision_key bigint,company_record_id int,database_name varchar(100));
INSERT @catalog_sag_company_database_names VALUES(2,1,'DB_PRUEBA');
