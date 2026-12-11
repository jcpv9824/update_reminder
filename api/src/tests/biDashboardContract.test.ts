import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  ApplySchema,
  BI_FRONTEND_PATHS,
  BI_LIMITS,
  BI_PERMISSIONS,
  BI_ROUTES,
  BiDashboardError,
  CHECK_KEYS,
  DatabaseOnlySchema,
  LinkCheckSchema,
  TypeCreateSchema,
  TypesOrderSchema,
  TypeUpdateSchema,
  type ApplyResponse,
  type BiDashboardType,
  type BiErrorBody,
  type BiUser,
  type DatabaseCheck,
  type DatabaseCheckResponse,
  type ExistingDashboard,
  type LinkCheckResponse,
  type TypesResponse,
  type UsersResponse,
  type WizardType,
} from "../lib/biDashboardContract";

/*
  CA-28 contrato cruzado: cada ejemplo de docs/tableros-bi/contract-examples.json cumple la forma de
  los tipos de api/src/lib/biDashboardContract.ts. Los validadores de abajo son espejo estricto de esos
  tipos (campos exactos, sin llaves de más); expectTypeOf comprueba en compilación que el espejo coincide.
*/

const examples = JSON.parse(readFileSync(new URL("../../../docs/tableros-bi/contract-examples.json", import.meta.url), "utf8"));

const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const checkStatus = z.enum(["ok", "warn", "error"]);
const checkKey = z.string().refine((key) => (CHECK_KEYS as readonly string[]).includes(key) || /^menu_code:[1-9]\d*$/.test(key));
const nonEmpty = z.string().min(1);

const DatabaseCheckV = z.object({ key: checkKey, status: checkStatus, message: nonEmpty }).strict();
const ExistingDashboardV = z.object({ id: z.number().int().positive(), tipo: nonEmpty, url: z.string() }).strict();
const WizardTypeV = z.object({
  id: z.number().int().positive(), name: nonEmpty, jsonType: nonEmpty, menuCode: z.string().regex(BI_LIMITS.menuCodePattern),
  sortOrder: z.number().int(), available: z.boolean(),
}).strict();
const DatabaseCheckResponseV = z.object({
  databaseName: nonEmpty, checks: z.array(DatabaseCheckV), blocking: z.boolean(), dashboards: z.array(ExistingDashboardV),
  fingerprint: z.union([fingerprint, z.literal("")]), types: z.array(WizardTypeV),
}).strict();
const BiUserV = z.object({ id: z.number().int().positive(), name: nonEmpty, nit: z.string(), email: z.string().email() }).strict();
const UsersResponseV = z.object({ users: z.array(BiUserV).max(BI_LIMITS.maxUsersListed), truncated: z.boolean() }).strict();
const LinkCheckResponseV = z.object({
  normalizedUrl: z.string(), formatOk: z.boolean(), message: z.string().optional(), reportName: z.string().optional(),
  reachable: z.union([z.literal(true), z.literal(false), z.literal("unknown")]),
}).strict();
const ApplyResponseV = z.object({
  databaseName: nonEmpty, databaseChanged: z.literal(true),
  dashboards: z.array(z.object({ tipo: nonEmpty, action: z.enum(["added", "replaced"]) }).strict()),
  orderBefore: z.array(z.string()), orderAfter: z.array(z.string()),
  permissionsInserted: z.number().int().nonnegative(), usersAffected: z.number().int().nonnegative(), auditRecorded: z.boolean(),
}).strict();
const BiErrorBodyV = z.object({
  error: nonEmpty,
  stage: z.enum(["validation", "audit", "database", "confirmation", "commit"]).optional(),
  databaseChanged: z.union([z.literal(false), z.literal("unknown")]).optional(),
  stale: z.boolean().optional(),
  invalidUserIds: z.array(z.number().int().positive()).optional(),
  unavailableTypeIds: z.array(z.number().int().positive()).optional(),
}).strict();
const BiDashboardTypeV = z.object({
  id: z.number().int().positive(), name: z.string().min(1).max(BI_LIMITS.maxTypeNameLength),
  jsonType: z.string().min(1).max(BI_LIMITS.maxJsonTypeLength), menuCode: z.string().regex(BI_LIMITS.menuCodePattern),
  sortOrder: z.number().int(), active: z.boolean(), used: z.boolean(), rowVersion: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
const TypesResponseV = z.object({ types: z.array(BiDashboardTypeV) }).strict();

describe("CA-28 el espejo coincide con los tipos del contrato (compilación)", () => {
  it("cada validador infiere exactamente el tipo del contrato", () => {
    expectTypeOf<z.infer<typeof DatabaseCheckV>>().toEqualTypeOf<DatabaseCheck>();
    expectTypeOf<z.infer<typeof ExistingDashboardV>>().toEqualTypeOf<ExistingDashboard>();
    expectTypeOf<z.infer<typeof WizardTypeV>>().toEqualTypeOf<WizardType>();
    expectTypeOf<z.infer<typeof DatabaseCheckResponseV>>().toEqualTypeOf<DatabaseCheckResponse>();
    expectTypeOf<z.infer<typeof BiUserV>>().toEqualTypeOf<BiUser>();
    expectTypeOf<z.infer<typeof UsersResponseV>>().toEqualTypeOf<UsersResponse>();
    expectTypeOf<z.infer<typeof LinkCheckResponseV>>().toMatchTypeOf<LinkCheckResponse>();
    expectTypeOf<z.infer<typeof ApplyResponseV>>().toEqualTypeOf<ApplyResponse>();
    expectTypeOf<z.infer<typeof BiErrorBodyV>>().toMatchTypeOf<BiErrorBody>();
    expectTypeOf<z.infer<typeof BiDashboardTypeV>>().toEqualTypeOf<BiDashboardType>();
    expectTypeOf<z.infer<typeof TypesResponseV>>().toEqualTypeOf<TypesResponse>();
  });
});

describe("CA-28 contract-examples.json cumple los tipos del contrato", () => {
  it("no trae ejemplos que nadie valide", () => {
    expect(Object.keys(examples).filter((key) => key !== "_comment").sort()).toEqual([
      "applyCommitUnknown", "applyInvalidUsers", "applyOk", "applyRequest", "applyStale",
      "databaseCheckBlocking", "databaseCheckOk", "linkCheckBadFormat", "linkCheckValid", "types", "users",
    ]);
  });

  it.each([
    ["databaseCheckOk", DatabaseCheckResponseV],
    ["databaseCheckBlocking", DatabaseCheckResponseV],
    ["users", UsersResponseV],
    ["linkCheckValid", LinkCheckResponseV],
    ["linkCheckBadFormat", LinkCheckResponseV],
    ["applyOk", ApplyResponseV],
    ["applyStale", BiErrorBodyV],
    ["applyInvalidUsers", BiErrorBodyV],
    ["applyCommitUnknown", BiErrorBodyV],
    ["types", TypesResponseV],
  ] as const)("%s", (name, schema) => {
    const result = (schema as z.ZodTypeAny).safeParse(examples[name]);
    expect(result.success ? [] : result.error.issues).toEqual([]);
  });

  it("applyRequest pasa ApplySchema sin cambios", () => {
    const parsed = ApplySchema.safeParse(examples.applyRequest);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(parsed.success && parsed.data).toEqual(examples.applyRequest);
  });

  it("ApplySchema rechaza llaves de más, tableros vacíos, typeId no entero y huellas inválidas", () => {
    expect(ApplySchema.safeParse({ ...examples.applyRequest, extra: 1 }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, dashboards: [] }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, dashboards: [{ typeId: 1.5, url: "x" }] }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, dashboards: [{ typeId: 1, url: "x", tipo: "A" }] }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, confirmationToken: "" }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, confirmationToken: "A".repeat(64) }).success).toBe(false);
    expect(ApplySchema.safeParse({ ...examples.applyRequest, userIds: [] }).success).toBe(true);
  });

  it("los demás cuerpos de solicitud aceptan su forma y rechazan llaves de más", () => {
    expect(DatabaseOnlySchema.safeParse({ database: examples.applyRequest.database }).success).toBe(true);
    expect(DatabaseOnlySchema.safeParse({ database: examples.applyRequest.database, x: 1 }).success).toBe(false);
    expect(LinkCheckSchema.safeParse({ url: examples.linkCheckValid.normalizedUrl }).success).toBe(true);
    expect(LinkCheckSchema.safeParse({ url: "x".repeat(BI_LIMITS.maxUrlLength + 1) }).success).toBe(false);
    expect(TypeCreateSchema.safeParse({ name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33" }).success).toBe(true);
    const type = examples.types.types[0];
    expect(TypeUpdateSchema.safeParse({ name: type.name, jsonType: type.jsonType, menuCode: type.menuCode, active: type.active, rowVersion: type.rowVersion }).success).toBe(true);
    expect(TypeUpdateSchema.safeParse({ ...type }).success).toBe(false); // id, sortOrder y used no se envían
    expect(TypesOrderSchema.safeParse({ ids: examples.types.types.map((item: { id: number }) => item.id) }).success).toBe(true);
    expect(TypesOrderSchema.safeParse({ ids: [] }).success).toBe(false);
  });
});

describe("CA-28 coherencia interna de los ejemplos con la ESPEC", () => {
  it.each(["databaseCheckOk", "databaseCheckBlocking"])("%s: chequeos en el orden fijo y uno por tipo activo", (name) => {
    const response = examples[name];
    const keys = response.checks.map((check: { key: string }) => check.key);
    expect(keys.slice(0, CHECK_KEYS.length)).toEqual([...CHECK_KEYS]);
    expect(keys.slice(CHECK_KEYS.length)).toEqual(response.types.map((type: { id: number }) => `menu_code:${type.id}`));
    expect(response.blocking).toBe(response.checks.some((check: { status: string }) => check.status === "error"));
    for (const check of response.checks.filter((item: { key: string }) => item.key.startsWith("menu_code:"))) {
      expect(check.status).not.toBe("error");
      const type = response.types.find((item: { id: number }) => `menu_code:${item.id}` === check.key);
      expect(type.available).toBe(check.status === "ok");
    }
    const sortOrders = response.types.map((type: { sortOrder: number }) => type.sortOrder);
    expect(sortOrders).toEqual([...sortOrders].sort((a, b) => a - b));
  });

  it("databaseCheckBlocking: sin tableros y huella vacía; databaseCheckOk: huella hex", () => {
    expect(examples.databaseCheckBlocking.dashboards).toEqual([]);
    expect(examples.databaseCheckBlocking.fingerprint).toBe("");
    expect(examples.databaseCheckOk.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(examples.applyRequest.confirmationToken).toBe(examples.databaseCheckOk.fingerprint);
  });

  it("los mensajes de los chequeos siguen las plantillas de la ESPEC §3.2", () => {
    const messages = Object.fromEntries(examples.databaseCheckOk.checks.map((check: { key: string; message: string }) => [check.key, check.message]));
    expect(messages.connection).toBe(`Conexión cifrada a la base ${examples.databaseCheckOk.databaseName}.`);
    expect(messages.parametros_web).toBe("parametros_web con la columna PowerBiTableros.");
    expect(messages.dashboards_json).toBe(`Lista de tableros actual: ${examples.databaseCheckOk.dashboards.length} tablero(s).`);
    expect(messages.tables).toBe("Tablas de usuarios, terceros, permisos y menú.");
    expect(messages.write_permissions).toBe("El usuario de SQL puede escribir los tableros y los permisos.");
    expect(messages.container_menu_codes).toBe("Opciones de menú INF e INF2.");
    for (const type of examples.databaseCheckOk.types) {
      expect(messages[`menu_code:${type.id}`]).toBe(type.available
        ? `Opción de menú ${type.menuCode} (${type.name}).`
        : `No existe la opción de menú ${type.menuCode} (${type.name}): ese tipo no se podrá escoger en esta base.`);
    }
    const blocking = Object.fromEntries(examples.databaseCheckBlocking.checks.map((check: { key: string; message: string }) => [check.key, check.message]));
    expect(blocking.parametros_web).toBe("La tabla parametros_web no tiene la columna PowerBiTableros: esta base no tiene los tableros BI instalados. Corra primero los scripts web que la crean.");
    expect(blocking.dashboards_json).toBe("No se pudo leer la lista de tableros.");
  });

  it("los mensajes de error del aplicar y del enlace son los de la ESPEC", () => {
    expect(examples.applyStale).toMatchObject({ stage: "confirmation", databaseChanged: false, stale: true });
    expect(examples.applyStale.error).toBe("La lista de tableros de la base cambió desde que la revisó. No se cambió nada: pruebe la conexión de nuevo.");
    expect(examples.applyInvalidUsers.error).toBe(`${examples.applyInvalidUsers.invalidUserIds.length} usuario(s) ya no están activos o no tienen correo. Vuelva a cargar la lista.`);
    expect(examples.applyCommitUnknown).toMatchObject({ stage: "commit", databaseChanged: "unknown" });
    expect(examples.applyCommitUnknown.error).toBe("No fue posible confirmar si se guardaron los tableros y se aplicaron los permisos (se perdió la conexión al confirmar). Revise los tableros y los permisos antes de reintentar.");
    expect(examples.linkCheckValid).toMatchObject({ formatOk: true, reachable: true, message: "Enlace válido." });
    expect(examples.linkCheckBadFormat).toMatchObject({
      formatOk: false, reachable: "unknown",
      message: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
    });
  });

  it("applyOk es coherente con applyRequest y databaseCheckOk", () => {
    const typesById = new Map(examples.databaseCheckOk.types.map((type: { id: number; jsonType: string }) => [type.id, type.jsonType]));
    expect(examples.applyOk.dashboards.map((item: { tipo: string }) => item.tipo))
      .toEqual(examples.applyRequest.dashboards.map((item: { typeId: number }) => typesById.get(item.typeId)));
    expect(examples.applyOk.orderBefore).toEqual(examples.databaseCheckOk.dashboards.map((item: { tipo: string }) => item.tipo));
    expect(examples.applyOk.databaseName).toBe(examples.applyRequest.database.databaseName);
  });

  it("los enlaces de los ejemplos traen r = base64 de {k,t} con GUID", () => {
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const urls = [
      examples.linkCheckValid.normalizedUrl,
      ...examples.databaseCheckOk.dashboards.map((item: { url: string }) => item.url),
      ...examples.applyRequest.dashboards.map((item: { url: string }) => item.url),
    ];
    for (const url of urls) {
      const r = new URL(url).searchParams.get("r")!;
      const decoded = JSON.parse(Buffer.from(r, "base64").toString("utf8"));
      expect(decoded.k).toMatch(guid);
      expect(decoded.t).toMatch(guid);
    }
  });

  it("los usuarios de ejemplo tienen NIT con puntos de miles y -dígito opcional", () => {
    for (const user of examples.users.users) expect(user.nit).toMatch(/^\d{1,3}(\.\d{3})*(-\d)?$/);
  });

  it("los tipos del ejemplo son tipos de la semilla de la migración 088 (ESPEC §16.1)", () => {
    const seed = [["BI Contable", "Contable", "INF21"], ["BI Comercial", "Comercial", "INF25"], ["BI Citas", "Citas", "INF26"], ["BI Inventarios", "Inventario", "INF29"]];
    for (const type of examples.types.types as BiDashboardType[]) {
      expect(seed).toContainEqual([type.name, type.jsonType, type.menuCode]);
    }
  });
});

describe("contrato: rutas, permisos y error controlado", () => {
  it("las rutas no llevan /api y siguen los prefijos de la ESPEC", () => {
    for (const route of Object.values(BI_ROUTES)) {
      expect(route.startsWith("/")).toBe(false);
      expect(route.startsWith("api/")).toBe(false);
    }
    expect(BI_ROUTES).toEqual({
      databaseCheck: "implementation/bi-dashboards/database/check",
      users: "implementation/bi-dashboards/users",
      linkCheck: "implementation/bi-dashboards/link/check",
      apply: "implementation/bi-dashboards/apply",
      wizardTypes: "implementation/bi-dashboards/types",
      types: "configuration/bi-dashboard-types",
      typeById: "configuration/bi-dashboard-types/{id}",
      typesOrder: "configuration/bi-dashboard-types/order",
    });
    expect(BI_FRONTEND_PATHS).toEqual({ wizard: "/implementacion/tableros-bi", types: "/configuracion/tipos-tablero-bi" });
  });

  it("las llaves de permiso son las de la ESPEC §9", () => {
    expect(BI_PERMISSIONS).toEqual({
      view: "implementation.bi_dashboards.view",
      apply: "implementation.bi_dashboards.apply",
      typesView: "configuration.bi_dashboard_types.view",
    });
  });

  it("BiDashboardError lleva estado y detalles para BiErrorBody", () => {
    const error = new BiDashboardError("Mensaje.", 409, { stale: true, stage: "confirmation", databaseChanged: false });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("BiDashboardError");
    expect(error.status).toBe(409);
    expect(BiErrorBodyV.safeParse({ error: error.message, ...error.details }).success).toBe(true);
    expect(new BiDashboardError("x", 400).details).toEqual({});
  });

  it("menuCodePattern acepta INF + 1 a 6 dígitos", () => {
    for (const code of ["INF2", "INF21", "INF123456"]) expect(BI_LIMITS.menuCodePattern.test(code)).toBe(true);
    for (const code of ["INF", "INF1234567", "inf21", "INF21A", "MNU21"]) expect(BI_LIMITS.menuCodePattern.test(code)).toBe(false);
    expect([...BI_LIMITS.containerMenuCodes]).toEqual(["INF", "INF2"]);
  });
});
