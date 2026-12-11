import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BI_PERMISSIONS } from "../lib/biDashboardContract";
import { allPermissionKeys, PERMISSION_CATALOG } from "../lib/permissionModel";

/*
  Tableros BI — migración 093 y permisos (ESPEC §9, §10). CA-29.
  Prueba estática del texto: no ejecuta SQL.
*/

const FILENAME = "093_bi_dashboard_types.sql";
const EXPECTED_SHA = "e784ba077af8d9e70945aeca8f81cea58c7381242661cd0624abdea213ce7997";
const migrationUrl = (file: string) => new URL(`../../../migration/sql/${file}`, import.meta.url);
const readBytes = (file: string) => (existsSync(migrationUrl(file)) ? readFileSync(migrationUrl(file)) : Buffer.alloc(0));
const bytes = readBytes(FILENAME);
const sql = bytes.toString("utf8");
/** Sin comentarios y con espacios colapsados, para buscar construcciones sin depender del formato. */
const code = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").replace(/\s+/g, " ");
const has = (pattern: RegExp) => expect(code).toMatch(pattern);

describe("CA-29 migración 093_bi_dashboard_types.sql", () => {
  it("existe y está en el MANIFEST con su SHA-256", () => {
    expect(bytes.length).toBeGreaterThan(0);
    const manifest = readFileSync(migrationUrl("MANIFEST.sha256"), "utf8");
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(digest).toBe(EXPECTED_SHA);
    const lines = manifest.split(/\r?\n/).filter((line) => line.trim().endsWith(FILENAME));
    expect(lines).toEqual([`${digest}  ${FILENAME}`]);
    expect(manifest).not.toContain("088_bi_dashboard_types.sql");
    expect(manifest).not.toContain("092_bi_dashboard_types.sql");
    expect(bytes.includes(13)).toBe(false);
  });

  it("rechaza otras bases y requiere SQL Server 2019 / nivel 150", () => {
    has(/IF CONVERT\(varbinary\(256\),DB_NAME\(\)\) NOT IN \(CONVERT\(varbinary\(256\),N'PortalSAGWeb'\),\s*CONVERT\(varbinary\(256\),N'PortalSAGWeb-TEST'\)\)\s*THROW/i);
    has(/ProductMajorVersion[^;]*<>\s*15\b/i);
    has(/compatibility_level/i);
    has(/<>\s?150/);
    has(/\bTHROW\b/i);
    has(/SET XACT_ABORT ON/i);
  });

  it("exige el esquema implementation, el rol portal_runtime y super_admin protegido", () => {
    has(/SCHEMA_ID\(N'implementation'\)/i);
    has(/DATABASE_PRINCIPAL_ID\(N'portal_runtime'\)/i);
    has(/super_admin/);
  });

  it("toma sp_getapplock dentro de una transacción y confirma al final", () => {
    has(/BEGIN TRAN(SACTION)?\b/i);
    has(/sys\.sp_getapplock|sp_getapplock/i);
    has(/@LockOwner ?= ?N'Transaction'/i);
    has(/COMMIT TRAN(SACTION)?\b/i);
    expect(code.search(/sp_getapplock/i)).toBeGreaterThan(code.search(/BEGIN TRAN/i));
    expect(code.search(/CREATE TABLE/i)).toBeGreaterThan(code.search(/sp_getapplock/i));
  });

  it("crea implementation.bi_dashboard_types con las columnas y restricciones de la ESPEC", () => {
    has(/CREATE TABLE implementation\.bi_dashboard_types/i);
    has(/\bid int IDENTITY ?\(1, ?1\) NOT NULL/i);
    has(/PK_bi_dashboard_types/);
    has(/\bname nvarchar\(80\) NOT NULL/i);
    has(/\bjson_type nvarchar\(50\) COLLATE Modern_Spanish_CI_AI NOT NULL/i);
    has(/\bmenu_code varchar\(30\) NOT NULL/i);
    has(/\bsort_order int NOT NULL/i);
    has(/\bactive bit NOT NULL/i);
    has(/DF_bi_dashboard_types_active/);
    has(/\bfirst_used_at datetime2\(3\) NULL/i);
    has(/\bcreated_by bigint NULL/i);
    has(/\bupdated_by bigint NULL/i);
    has(/\bcreated_at datetime2\(3\) NOT NULL/i);
    has(/\bupdated_at datetime2\(3\) NOT NULL/i);
    has(/\brow_version rowversion NOT NULL/i);
    has(/CONSTRAINT UX_bi_dashboard_types_json UNIQUE ?\(json_type\)/i);
    has(/CONSTRAINT UX_bi_dashboard_types_menu UNIQUE ?\(menu_code\)/i);
    has(/CONSTRAINT CK_bi_dashboard_types_menu CHECK ?\(menu_code LIKE 'INF\[0-9\]%'\)/i);
  });

  it("es re-ejecutable: la tabla se crea solo si no existe", () => {
    has(/OBJECT_ID\(N'implementation\.bi_dashboard_types'/i);
    expect(code).not.toMatch(/\bDROP (TABLE|SCHEMA|PROCEDURE|VIEW)\b/i);
    expect(code).not.toMatch(/\bTRUNCATE\b/i);
    expect(code).not.toMatch(/\bDELETE FROM\b/i);
  });

  it("siembra los 4 tipos de la ESPEC §16.1, en orden, solo si la tabla está vacía", () => {
    has(/N?'BI Contable' ?, ?N?'Contable' ?, ?N?'INF21' ?, ?1\b/);
    has(/N?'BI Comercial' ?, ?N?'Comercial' ?, ?N?'INF25' ?, ?2\b/);
    has(/N?'BI Citas' ?, ?N?'Citas' ?, ?N?'INF26' ?, ?3\b/);
    has(/N?'BI Inventarios' ?, ?N?'Inventario' ?, ?N?'INF29' ?, ?4\b/);
    const seedRows = code.match(/\( ?N?'BI [^']+' ?, ?N?'[^']+' ?, ?N?'INF\d+' ?, ?\d+ ?\)/g) ?? [];
    expect(seedRows).toHaveLength(4);
    has(/NOT EXISTS ?\( ?SELECT (1|\*|TOP ?\(?1\)?[^)]*) FROM implementation\.bi_dashboard_types|\(SELECT COUNT\(\*\) FROM implementation\.bi_dashboard_types\) ?= ?0/i);
  });

  it("Shapethy no está en la semilla (§16.1)", () => {
    expect(sql.toLowerCase()).not.toContain("shapethy");
  });

  it("da SELECT, INSERT, UPDATE a portal_runtime y niega DELETE", () => {
    has(/GRANT SELECT ?, ?INSERT ?, ?UPDATE ON (OBJECT::)?implementation\.bi_dashboard_types TO portal_runtime/i);
    has(/DENY DELETE ON (OBJECT::)?implementation\.bi_dashboard_types TO portal_runtime/i);
    expect(code).not.toMatch(/GRANT [^;]*\bDELETE\b[^;]*bi_dashboard_types/i);
  });

  it("registra los 3 permisos en security.permissions y los da a super_admin", () => {
    for (const key of Object.values(BI_PERMISSIONS)) expect(code).toContain(`'${key}'`);
    has(/INSERT (INTO )?security\.permissions/i);
    has(/INSERT (INTO )?security\.role_permissions/i);
    has(/N?'super_admin'/);
  });

  it("no escribe datos de clientes ni toca otras tablas operativas", () => {
    expect(code).not.toMatch(/\bparametros_web\b|\busuarios_permisos_web\b|\bMenu_Web\b/i);
    expect(code).not.toMatch(/\bUPDATE security\.role_permissions\b|\bDELETE security\./i);
  });
});

describe("CA-29 permisos en permissionModel.ts (ESPEC §9)", () => {
  it("Implementación › Tableros BI con view y apply", () => {
    const implementation = PERMISSION_CATALOG.find((module) => module.id === "implementation")!;
    const option = implementation.options.find((item) => item.id === "bi_dashboards");
    expect(option).toBeDefined();
    expect(option!.label).toBe("Tableros BI");
    expect(option!.actions.map((action) => `${option!.permissionPrefix}.${action.id}`)).toEqual([BI_PERMISSIONS.view, BI_PERMISSIONS.apply]);
    expect(option!.actions[1].label).toBe("Aplicar tableros BI");
  });

  it("Configuración › Tipos de tablero BI con view", () => {
    const configuration = PERMISSION_CATALOG.find((module) => module.id === "configuration")!;
    const option = configuration.options.find((item) => item.id === "bi_dashboard_types");
    expect(option).toBeDefined();
    expect(option!.label).toBe("Tipos de tablero BI");
    expect(option!.actions.map((action) => `${option!.permissionPrefix}.${action.id}`)).toEqual([BI_PERMISSIONS.typesView]);
    expect(option!.actions[0].label).toBe("Entrar (ver, crear y editar tipos)");
  });

  it("las 3 llaves del contrato están en el catálogo", () => {
    const keys = allPermissionKeys();
    for (const key of Object.values(BI_PERMISSIONS)) expect(keys).toContain(key);
  });
});
