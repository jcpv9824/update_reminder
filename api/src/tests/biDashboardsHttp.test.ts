import { readFileSync } from "node:fs";
import { HttpRequest, type HttpResponseInit } from "@azure/functions";
import { describe, expect, it, vi } from "vitest";
import {
  BiDashboardError,
  type AuditWriter,
  type BiActor,
  type BiApplyOutcome,
  type BiApplyPlan,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiInspection,
  type LinkCheckResponse,
} from "../lib/biDashboardContract";
import { CommitOutcomeUnknownError } from "../lib/companyDatabase";
import { dashboardsFingerprint } from "../lib/biDashboardJson";
import { biDashboardConfirmationToken } from "../lib/biDashboardSetup";
import { createBiDashboardHandlers } from "../functions/biDashboards";

/*
  Tableros BI — HTTP del asistente (ESPEC §8). CA-01, CA-02, CA-13, CA-15, CA-28 y cabeceras.
  Handlers con dependencias falsas: sin SQL, sin red, sin credenciales reales.
*/

const examples = JSON.parse(readFileSync(new URL("../../../docs/tableros-bi/contract-examples.json", import.meta.url), "utf8"));

const SQL_PASSWORD = "Clave-QA-no-real-987";
const SQL_HOST = "sql-qa-http.ejemplo.com";
const SQL_USER = "lector_qa_http";
const DATABASE = { server: `${SQL_HOST},54103`, databaseName: "DEMO-DB", username: SQL_USER, password: SQL_PASSWORD };
const OLD_URL = examples.databaseCheckOk.dashboards[0].url as string;
const RAW_ONE = JSON.stringify([{ id: 1, tipo: "Comercial", url: OLD_URL }]);
const UNKNOWN_KEYS = "La solicitud trae datos que no se esperan.";

const ACTOR: BiActor = { id: "user-qa", email: "qa@ejemplo.com", canView: true, canApply: true };

// ------------------------------------------------------------------ dobles
const SEED: BiDashboardType[] = [
  { id: 1, name: "BI Contable", jsonType: "Contable", menuCode: "INF21", sortOrder: 1, active: true, used: false, rowVersion: "AAAAAAAAB9E=" },
  { id: 2, name: "BI Comercial", jsonType: "Comercial", menuCode: "INF25", sortOrder: 2, active: true, used: false, rowVersion: "AAAAAAAAB9I=" },
  { id: 3, name: "BI Inventarios", jsonType: "Inventario", menuCode: "INF29", sortOrder: 3, active: true, used: false, rowVersion: "AAAAAAAAB9M=" },
];
const confirmationToken = biDashboardConfirmationToken(DATABASE, dashboardsFingerprint(RAW_ONE), SEED);

function memoryStore(overrides: Partial<Record<number, Partial<BiDashboardType>>> = {}): BiDashboardTypeStore {
  const types = SEED.map((type) => ({ ...type, ...(overrides[type.id] ?? {}) }));
  return {
    list: vi.fn(async () => [...types].sort((a, b) => a.sortOrder - b.sortOrder).map((type) => ({ ...type }))),
    create: vi.fn(async () => { throw new Error("no esperado"); }),
    update: vi.fn(async () => { throw new Error("no esperado"); }),
    reorder: vi.fn(async () => { throw new Error("no esperado"); }),
    reserveForApply: vi.fn(async () => undefined),
  };
}

type DbOptions = { missingCodes?: string[]; raw?: string | null; inspection?: Partial<BiInspection>; applyError?: unknown; invalidUserIds?: number[]; commitUnknown?: "applied" | "not-applied" };

function fakeDatabase(options: DbOptions = {}) {
  const state = { raw: options.raw === undefined ? RAW_ONE : options.raw };
  const sessions: Array<{ apply: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
  const openDatabase = vi.fn(async (_database: unknown) => {
    const session = {
      inspect: vi.fn(async (menuCodes: string[]): Promise<BiInspection> => ({
        databaseName: "DEMO-DB", hasParametrosWeb: true, hasPowerBiColumn: true, parametrosRows: 1, missingObjects: [],
        canUpdateParametros: true, canInsertPermissions: true,
        existingMenuCodes: menuCodes.filter((code) => !(options.missingCodes ?? []).includes(code)),
        rawJson: state.raw, ...options.inspection,
      })),
      listUsers: vi.fn(async () => examples.users),
      apply: vi.fn(async (plan: BiApplyPlan): Promise<BiApplyOutcome> => {
        if (options.applyError) throw options.applyError;
        if (dashboardsFingerprint(state.raw) !== plan.expectedFingerprint) throw new BiDashboardError(examples.applyStale.error, 409, { stale: true });
        if (options.invalidUserIds) throw new BiDashboardError(examples.applyInvalidUsers.error, 409, { invalidUserIds: options.invalidUserIds });
        if (options.commitUnknown === "not-applied") throw new CommitOutcomeUnknownError();
        state.raw = plan.newJson;
        if (options.commitUnknown === "applied") throw new CommitOutcomeUnknownError();
        return { permissionsInserted: 7, targets: 2 };
      }),
      readDashboardsRaw: vi.fn(async () => state.raw),
      close: vi.fn(async () => undefined),
    };
    sessions.push(session);
    return session;
  });
  return { openDatabase, sessions, state };
}

type AuditEntry = Parameters<AuditWriter>[0];
function fakeAudit(failOn: string[] = []) {
  const entries: AuditEntry[] = [];
  const audit = vi.fn(async (entry: AuditEntry) => {
    entries.push(entry);
    if (failOn.includes(entry.action)) throw new Error("auditoría caída");
    return undefined;
  });
  return { audit, entries };
}

function setup(options: { actor?: BiActor | null; db?: DbOptions; store?: BiDashboardTypeStore; auditFailOn?: string[]; link?: LinkCheckResponse; rateLimited?: boolean } = {}) {
  const db = fakeDatabase(options.db);
  const { audit, entries } = fakeAudit(options.auditFailOn);
  const typeStore = options.store ?? memoryStore();
  const verifyLink = vi.fn(async (_url: string) => options.link ?? examples.linkCheckValid);
  const rateLimit = vi.fn(async () => (options.rateLimited ? { status: 429, jsonBody: { error: "Demasiadas solicitudes." } } : null));
  const authenticate = vi.fn(async () => (options.actor === undefined ? ACTOR : options.actor));
  const handlers = createBiDashboardHandlers({ authenticate, rateLimit, openDatabase: db.openDatabase, typeStore, audit, verifyLink });
  return { handlers, db, audit, entries, typeStore, verifyLink, rateLimit };
}

function req(route: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
  return new HttpRequest({
    method,
    url: `https://qa.invalid/api/${route}`,
    ...(body === undefined ? {} : { body: { string: typeof body === "string" ? body : JSON.stringify(body) } }),
  });
}

const header = (response: HttpResponseInit, name: string) => new Headers(response.headers as ConstructorParameters<typeof Headers>[0]).get(name);
function expectSafeHeaders(response: HttpResponseInit) {
  expect(header(response, "Cache-Control")).toBe("no-store");
  expect(header(response, "X-Content-Type-Options")).toBe("nosniff");
}

function applyBody(overrides: Record<string, unknown> = {}) {
  return { ...examples.applyRequest, database: DATABASE, confirmationToken, ...overrides };
}

type HandlerName = "databaseCheck" | "users" | "linkCheck" | "apply" | "wizardTypes";
const CALLS: Array<[HandlerName, () => HttpRequest]> = [
  ["databaseCheck", () => req("implementation/bi-dashboards/database/check", { database: DATABASE })],
  ["users", () => req("implementation/bi-dashboards/users", { database: DATABASE })],
  ["linkCheck", () => req("implementation/bi-dashboards/link/check", { url: OLD_URL })],
  ["apply", () => req("implementation/bi-dashboards/apply", applyBody())],
  ["wizardTypes", () => req("implementation/bi-dashboards/types")],
];

function expectNothingTouched(context: ReturnType<typeof setup>) {
  expect(context.db.openDatabase).not.toHaveBeenCalled();
  expect(context.verifyLink).not.toHaveBeenCalled();
  expect(context.audit).not.toHaveBeenCalled();
  expect(context.typeStore.list).not.toHaveBeenCalled();
  expect(context.typeStore.reserveForApply).not.toHaveBeenCalled();
}

// ================================================================== autorización
describe("autorización de los 5 endpoints del asistente", () => {
  it.each(CALLS)("sin sesión: %s → 401 {error:\"No autenticado.\"}", async (name, makeRequest) => {
    const context = setup({ actor: null });
    const response = await context.handlers[name](makeRequest());
    expect(response.status).toBe(401);
    expect(response.jsonBody).toEqual({ error: "No autenticado." });
    expectSafeHeaders(response);
    expectNothingTouched(context);
  });

  it.each(CALLS)("CA-01 sin permiso view: %s → 403 sin tocar nada", async (name, makeRequest) => {
    const context = setup({ actor: { ...ACTOR, canView: false, canApply: true } });
    const response = await context.handlers[name](makeRequest());
    expect(response.status).toBe(403);
    expect(typeof (response.jsonBody as { error: unknown }).error).toBe("string");
    expectSafeHeaders(response);
    expectNothingTouched(context);
  });

  it("CA-02 sin permiso apply: apply → 403 sin auditar ni abrir la base", async () => {
    const context = setup({ actor: { ...ACTOR, canApply: false } });
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody()));
    expect(response.status).toBe(403);
    expectSafeHeaders(response);
    expectNothingTouched(context);
  });

  it.each(CALLS.filter(([name]) => name !== "apply"))("CA-02 sin permiso apply: %s sigue respondiendo 200", async (name, makeRequest) => {
    const context = setup({ actor: { ...ACTOR, canApply: false } });
    const response = await context.handlers[name](makeRequest());
    expect(response.status).toBe(200);
  });

  it.each(CALLS)("rate limit: %s devuelve la respuesta del limitador sin tocar nada", async (name, makeRequest) => {
    const context = setup({ rateLimited: true });
    const response = await context.handlers[name](makeRequest());
    expect(response.status).toBe(429);
    expectSafeHeaders(response);
    expectNothingTouched(context);
  });
});

// ================================================================== respuestas exitosas (CA-28)
describe("CA-28 respuestas con la forma de contract-examples.json", () => {
  it("databaseCheck 200 = databaseCheckOk (con la huella real) y no escribe", async () => {
    const context = setup({ db: { missingCodes: ["INF29"] } });
    const response = await context.handlers.databaseCheck(req("implementation/bi-dashboards/database/check", { database: DATABASE }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual({ ...examples.databaseCheckOk, fingerprint: confirmationToken });
    expect(context.db.sessions[0].apply).not.toHaveBeenCalled();
    expect(context.db.sessions[0].close).toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it("databaseCheck bloqueante 200 = databaseCheckBlocking", async () => {
    const context = setup({ db: { inspection: { hasPowerBiColumn: false, rawJson: null } } });
    const response = await context.handlers.databaseCheck(req("implementation/bi-dashboards/database/check", { database: DATABASE }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.databaseCheckBlocking);
  });

  it("users 200 = ejemplo users (CA-16)", async () => {
    const context = setup();
    const response = await context.handlers.users(req("implementation/bi-dashboards/users", { database: DATABASE }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.users);
    expect(context.db.sessions[0].apply).not.toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it("linkCheck 200 devuelve lo del verificador y no abre la base", async () => {
    const context = setup();
    const response = await context.handlers.linkCheck(req("implementation/bi-dashboards/link/check", { url: OLD_URL }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.linkCheckValid);
    expect(context.verifyLink).toHaveBeenCalledWith(OLD_URL);
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it("linkCheck con formato malo también es 200 (linkCheckBadFormat)", async () => {
    const context = setup({ link: examples.linkCheckBadFormat });
    const response = await context.handlers.linkCheck(req("implementation/bi-dashboards/link/check", { url: "https://app.powerbi.com/groups/me/reports/abc" }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.linkCheckBadFormat);
  });

  it("wizardTypes 200: solo activos, en orden, available:true, solo campos de WizardType", async () => {
    const context = setup({ store: memoryStore({ 2: { active: false }, 1: { sortOrder: 5, used: true } }) });
    const response = await context.handlers.wizardTypes(req("implementation/bi-dashboards/types"));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual({
      types: [
        { id: 3, name: "BI Inventarios", jsonType: "Inventario", menuCode: "INF29", sortOrder: 3, available: true },
        { id: 1, name: "BI Contable", jsonType: "Contable", menuCode: "INF21", sortOrder: 5, available: true },
      ],
    });
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it("apply 200 = applyOk; audita la solicitud antes y el resultado después", async () => {
    const context = setup();
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody()));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.applyOk);
    expectSafeHeaders(response);
    expect(context.entries.map((entry) => entry.action)).toEqual(["bi_dashboards_apply_requested", "bi_dashboards_applied"]);
    const requestedOrder = context.audit.mock.invocationCallOrder[0];
    expect(requestedOrder).toBeLessThan(context.db.openDatabase.mock.invocationCallOrder[0]);
    for (const entry of context.entries) {
      expect(entry).toMatchObject({ entityId: "DEMO-DB", companyName: "DEMO-DB", performedBy: ACTOR.id, performedByEmail: ACTOR.email });
    }
    expect(context.entries[1].metadata).toMatchObject({
      dashboards: examples.applyOk.dashboards,
      userCount: 2,
      permissionsInserted: 7,
      targets: 2,
    });
  });
});

// ================================================================== CA-13 auditoría
describe("CA-13 auditoría del aplicar", () => {
  it("si la auditoría previa falla → 503 stage audit, databaseChanged:false y openDatabase NO se llama", async () => {
    const context = setup({ auditFailOn: ["bi_dashboards_apply_requested"] });
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody()));
    expect(response.status).toBe(503);
    expect(response.jsonBody).toMatchObject({ stage: "audit", databaseChanged: false });
    expect(typeof (response.jsonBody as { error: unknown }).error).toBe("string");
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expect(context.typeStore.reserveForApply).not.toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it("si la auditoría final falla → 200 con auditRecorded:false (la base ya cambió)", async () => {
    const context = setup({ auditFailOn: ["bi_dashboards_applied"] });
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody()));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual({ ...examples.applyOk, auditRecorded: false });
  });

  it.each([
    ["stale", { raw: "[]" }, 409, examples.applyStale],
    ["invalidUserIds", { invalidUserIds: [103] }, 409, examples.applyInvalidUsers],
    ["commit incierto", { commitUnknown: "not-applied" as const }, 502, examples.applyCommitUnknown],
    ["commit incierto con JSON aplicado", { commitUnknown: "applied" as const }, 502, examples.applyCommitUnknown],
  ] as const)("fallo %s → cuerpo BiErrorBody del ejemplo y auditoría bi_dashboards_apply_failed", async (_name, db, status, body) => {
    const context = setup({ db: db as DbOptions });
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody()));
    expect(response.status).toBe(status);
    expect(response.jsonBody).toEqual(body);
    expectSafeHeaders(response);
    expect(context.entries.map((entry) => entry.action)).toEqual(["bi_dashboards_apply_requested", "bi_dashboards_apply_failed"]);
    expect(context.entries[1].metadata).toMatchObject({ stage: (body as { stage: string }).stage });
    expect(context.typeStore.reserveForApply).toHaveBeenCalledTimes(status === 409 && _name === "stale" ? 0 : 1);
  });

  it("ninguna llamada de auditoría ni respuesta contiene contraseña, servidor, usuario SQL ni URL", async () => {
    const scenarios: Array<Parameters<typeof setup>[0]> = [
      {},
      { auditFailOn: ["bi_dashboards_applied"] },
      { db: { raw: "[]" } },
      { db: { invalidUserIds: [103] } },
      { db: { commitUnknown: "not-applied" } },
      { db: { applyError: Object.assign(new Error(`Login failed ${SQL_HOST} ${SQL_PASSWORD}`), { code: "ELOGIN" }) } },
      { db: { missingCodes: ["INF25"] } },
    ];
    const audited: unknown[] = [];
    const responses: unknown[] = [];
    for (const scenario of scenarios) {
      const context = setup(scenario);
      responses.push(await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody())));
      audited.push(...context.audit.mock.calls);
    }
    expect(audited.length).toBeGreaterThanOrEqual(scenarios.length * 2);
    for (const text of [JSON.stringify(audited), JSON.stringify(responses)]) {
      expect(text).not.toContain(SQL_PASSWORD);
      expect(text).not.toContain(SQL_HOST);
      expect(text).not.toContain("54103");
      expect(text).not.toContain(SQL_USER);
    }
    const auditText = JSON.stringify(audited);
    expect(auditText).not.toMatch(/https?:\/\//i);
    expect(auditText.toLowerCase()).not.toContain("powerbi");
    expect(auditText).not.toContain("eyJrIjoi");
  });
});

// ================================================================== CA-15 validación
describe("CA-15 validación del cuerpo", () => {
  it.each([
    ["apply con llave de más", "apply", "implementation/bi-dashboards/apply", () => ({ ...applyBody(), extra: true })],
    ["apply con llave de más en un tablero", "apply", "implementation/bi-dashboards/apply", () => applyBody({ dashboards: [{ typeId: 1, url: OLD_URL, tipo: "Contable" }] })],
    ["apply con llave de más en la conexión", "apply", "implementation/bi-dashboards/apply", () => applyBody({ database: { ...DATABASE, port: 1433 } })],
    ["databaseCheck con llave de más", "databaseCheck", "implementation/bi-dashboards/database/check", () => ({ database: DATABASE, confirmationToken: "x" })],
    ["users con llave de más", "users", "implementation/bi-dashboards/users", () => ({ database: DATABASE, limit: 10 })],
    ["linkCheck con llave de más", "linkCheck", "implementation/bi-dashboards/link/check", () => ({ url: OLD_URL, verify: true })],
  ] as const)("%s → 400 «La solicitud trae datos que no se esperan.»", async (_name, handler, route, body) => {
    const context = setup();
    const response = await context.handlers[handler](req(route, body()));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: UNKNOWN_KEYS });
    expectSafeHeaders(response);
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expect(context.verifyLink).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });

  it("apply con typeId repetido → 400 stage validation, sin abrir la base", async () => {
    const context = setup();
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody({ dashboards: [{ typeId: 1, url: OLD_URL }, { typeId: 1, url: OLD_URL }] })));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ stage: "validation" });
    expect(context.db.openDatabase).not.toHaveBeenCalled();
  });

  it("apply con URL inválida → 400 con el mensaje de normalizeDashboardUrl, sin abrir la base", async () => {
    const context = setup();
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody({ dashboards: [{ typeId: 1, url: "https://evil.example.com/view?r=abc" }] })));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: "No es un enlace de Power BI." });
    expect(context.db.openDatabase).not.toHaveBeenCalled();
  });

  it("M1 (§16.2) apply con </script> en el enlace → 400 caracteres no permitidos, sin abrir la base", async () => {
    const context = setup();
    const url = `${OLD_URL}</script><script>alert(1)</script>`;
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", applyBody({ dashboards: [{ typeId: 1, url }] })));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI." });
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expectSafeHeaders(response);
  });

  it.each([
    ["sin tableros", { dashboards: [] }, "Agregue al menos un tablero."],
    ["confirmación que no es huella", { confirmationToken: "abc" }, "La confirmación no es válida. Revise de nuevo la conexión."],
    ["sin confirmación", { confirmationToken: undefined }, null],
  ])("apply %s → 400 sin auditar ni abrir la base", async (_name, overrides, message) => {
    const context = setup();
    const body = applyBody(overrides);
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", JSON.parse(JSON.stringify(body))));
    expect(response.status).toBe(400);
    if (message) expect(response.jsonBody).toMatchObject({ error: message });
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });

  it("linkCheck con enlace de más de 2000 caracteres → 400 «El enlace es demasiado largo.»", async () => {
    const context = setup();
    const response = await context.handlers.linkCheck(req("implementation/bi-dashboards/link/check", { url: `https://app.powerbi.com/view?r=${"a".repeat(2000)}` }));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: "El enlace es demasiado largo." });
    expect(context.verifyLink).not.toHaveBeenCalled();
  });

  it("cuerpo que no es JSON → 400 sin tocar nada", async () => {
    const context = setup();
    const response = await context.handlers.databaseCheck(req("implementation/bi-dashboards/database/check", "{no es json"));
    expect(response.status).toBe(400);
    expectSafeHeaders(response);
    expect(context.db.openDatabase).not.toHaveBeenCalled();
  });

  it("cuerpo de más de 64 KB → rechazado sin abrir la base ni auditar", async () => {
    const context = setup();
    // Cuerpo válido para ApplySchema (≤ 5.000 usuarios, enlaces ≤ 2.000): solo el tamaño lo debe rechazar.
    const big = applyBody({ userIds: Array.from({ length: 4900 }, (_, index) => 1_000_000 + index) });
    const text = JSON.stringify(big) + " ".repeat(70 * 1024);
    expect(text.length).toBeGreaterThan(64 * 1024);
    const response = await context.handlers.apply(req("implementation/bi-dashboards/apply", text));
    expect([400, 413]).toContain(response.status);
    expect(context.db.openDatabase).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });

  it("error inesperado → 500 sin detalles internos", async () => {
    const store = memoryStore();
    (store.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error(`PRIVATE_SQL ${SQL_PASSWORD}`));
    const context = setup({ store });
    const response = await context.handlers.wizardTypes(req("implementation/bi-dashboards/types"));
    expect(response.status).toBe(500);
    expect(JSON.stringify(response)).not.toContain("PRIVATE_SQL");
    expect(JSON.stringify(response)).not.toContain(SQL_PASSWORD);
    expectSafeHeaders(response);
  });
});
