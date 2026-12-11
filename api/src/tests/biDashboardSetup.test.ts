import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ApplySchema,
  BI_LIMITS,
  BiDashboardError,
  type BiApplyOutcome,
  type BiApplyPlan,
  type BiDashboardSession,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiInspection,
  type UsersResponse,
} from "../lib/biDashboardContract";
import { CommitOutcomeUnknownError, CompanyDatabaseSchema } from "../lib/companyDatabase";
import { dashboardsFingerprint } from "../lib/biDashboardJson";
import { applyBiDashboards, biDashboardConfirmationToken, checkBiDatabase, listBiUsers } from "../lib/biDashboardSetup";

/*
  Tableros BI — servicio (ESPEC §3.2, §6). CA-03, CA-04, CA-05, CA-09, CA-10, CA-11, CA-12, CA-14, CA-15.
  Sesión falsa que implementa BiDashboardSession y BiDashboardTypeStore en memoria. Sin SQL real.
*/

const examples = JSON.parse(readFileSync(new URL("../../../docs/tableros-bi/contract-examples.json", import.meta.url), "utf8"));

const SQL_PASSWORD = "Clave-QA-no-real-123";
const SQL_SERVER = "sql-qa.ejemplo.com,54103";
const database = CompanyDatabaseSchema.parse({ server: SQL_SERVER, databaseName: "DEMO-DB", username: "lector_qa", password: SQL_PASSWORD });

const URL_A = examples.applyRequest.dashboards[0].url as string;
const URL_B = examples.applyRequest.dashboards[1].url as string;
const OLD_URL = examples.databaseCheckOk.dashboards[0].url as string;
const RAW_ONE = JSON.stringify([{ id: 1, tipo: "Comercial", url: OLD_URL }]);

const STALE = "La lista de tableros de la base cambió desde que la revisó. No se cambió nada: pruebe la conexión de nuevo.";
const COMMIT_UNKNOWN = examples.applyCommitUnknown.error;

// ------------------------------------------------------------------ store de tipos en memoria
const SEED: BiDashboardType[] = [
  { id: 1, name: "BI Contable", jsonType: "Contable", menuCode: "INF21", sortOrder: 1, active: true, used: false, rowVersion: "AAAAAAAAB9E=" },
  { id: 2, name: "BI Comercial", jsonType: "Comercial", menuCode: "INF25", sortOrder: 2, active: true, used: false, rowVersion: "AAAAAAAAB9I=" },
  { id: 3, name: "BI Inventarios", jsonType: "Inventario", menuCode: "INF29", sortOrder: 3, active: true, used: false, rowVersion: "AAAAAAAAB9M=" },
];
const confirmationToken = (raw: string | null) => biDashboardConfirmationToken(database, dashboardsFingerprint(raw), SEED);

function memoryStore(overrides: Partial<Record<number, Partial<BiDashboardType>>> = {}, options: { failReservation?: boolean } = {}) {
  const types = SEED.map((type) => ({ ...type, ...(overrides[type.id] ?? {}) }));
  const store = {
    types,
    list: vi.fn(async () => [...types].sort((a, b) => a.sortOrder - b.sortOrder).map((type) => ({ ...type }))),
    create: vi.fn(async () => { throw new Error("no se espera crear tipos en el asistente"); }),
    update: vi.fn(async () => { throw new Error("no se espera editar tipos en el asistente"); }),
    reorder: vi.fn(async () => { throw new Error("no se espera reordenar tipos en el asistente"); }),
    reserveForApply: vi.fn(async (expected: Pick<BiDashboardType, "id" | "rowVersion">[]) => {
      if (options.failReservation) throw new Error("store caído");
      const unavailable = expected.filter(({ id, rowVersion }) =>
        !types.some((type) => type.id === id && type.active && type.rowVersion === rowVersion));
      if (unavailable.length) {
        throw new BiDashboardError("Algún tipo de tablero ya no está disponible.", 409, {
          stage: "validation", unavailableTypeIds: unavailable.map(({ id }) => id),
        });
      }
      for (const type of types) if (expected.some(({ id }) => id === type.id)) type.used = true;
    }),
  } satisfies BiDashboardTypeStore & { types: BiDashboardType[] };
  return store;
}

// ------------------------------------------------------------------ base de la compañía simulada
type DbOptions = {
  raw?: string | null;
  inspection?: Partial<BiInspection>;
  /** Códigos que NO existen en Menu_Web. */
  missingCodes?: string[];
  users?: UsersResponse;
  outcome?: BiApplyOutcome;
  applyError?: unknown;
  invalidUserIds?: number[];
  commitUnknown?: "applied" | "not-applied";
  /** Índices (0, 1, …) de las aperturas que fallan. */
  failOpens?: Record<number, unknown>;
  failRead?: boolean;
  failInspect?: unknown;
};

function fakeDatabase(options: DbOptions = {}) {
  const state = { raw: options.raw === undefined ? RAW_ONE : options.raw };
  const sessions: Array<BiDashboardSession & { closed: boolean; apply: ReturnType<typeof vi.fn> }> = [];
  const plans: BiApplyPlan[] = [];
  let opens = 0;
  const openDatabase = vi.fn(async (_database: unknown) => {
    const index = opens++;
    if (options.failOpens && index in options.failOpens) throw options.failOpens[index];
    const session = {
      closed: false,
      inspect: vi.fn(async (menuCodes: string[]): Promise<BiInspection> => {
        if (options.failInspect) throw options.failInspect;
        return {
          databaseName: "DEMO-DB",
          hasParametrosWeb: true,
          hasPowerBiColumn: true,
          parametrosRows: 1,
          missingObjects: [],
          canUpdateParametros: true,
          canInsertPermissions: true,
          existingMenuCodes: menuCodes.filter((code) => !(options.missingCodes ?? []).includes(code)),
          rawJson: state.raw,
          ...options.inspection,
        };
      }),
      listUsers: vi.fn(async (_limit: number) => options.users ?? examples.users),
      apply: vi.fn(async (plan: BiApplyPlan): Promise<BiApplyOutcome> => {
        plans.push(plan);
        if (options.applyError) throw options.applyError;
        if (dashboardsFingerprint(state.raw) !== plan.expectedFingerprint) throw new BiDashboardError(STALE, 409, { stale: true });
        if (options.invalidUserIds) {
          throw new BiDashboardError(`${options.invalidUserIds.length} usuario(s) ya no están activos o no tienen correo. Vuelva a cargar la lista.`, 409, { invalidUserIds: options.invalidUserIds });
        }
        if (options.commitUnknown === "not-applied") throw new CommitOutcomeUnknownError();
        state.raw = plan.newJson;
        if (options.commitUnknown === "applied") throw new CommitOutcomeUnknownError();
        return options.outcome ?? { permissionsInserted: 7, targets: 2 };
      }),
      readDashboardsRaw: vi.fn(async () => {
        if (options.failRead) throw new Error("conexión perdida");
        return state.raw;
      }),
      close: vi.fn(async () => { session.closed = true; }),
    };
    sessions.push(session);
    return session;
  });
  return { openDatabase, sessions, plans, state };
}

function applyInput(overrides: Record<string, unknown> = {}, raw: string | null = RAW_ONE) {
  return ApplySchema.parse({
    database: { server: SQL_SERVER, databaseName: "DEMO-DB", username: "lector_qa", password: SQL_PASSWORD },
    dashboards: [{ typeId: 1, url: URL_A }, { typeId: 2, url: URL_B }],
    userIds: [101, 103],
    confirmationToken: confirmationToken(raw),
    ...overrides,
  });
}

async function rejection(promise: Promise<unknown>): Promise<BiDashboardError> {
  const error = await promise.then(() => { throw new Error("se esperaba un error"); }, (caught) => caught);
  expect(error).toBeInstanceOf(BiDashboardError);
  return error as BiDashboardError;
}

const allClosed = (sessions: Array<{ closed: boolean }>) => sessions.every((session) => session.closed);

// ================================================================== checkBiDatabase
describe("checkBiDatabase", () => {
  it("la huella opaca es estable y cambia al cambiar el JSON o el catálogo, incluso manteniendo el mismo ID", () => {
    const rawHash = dashboardsFingerprint(RAW_ONE);
    const token = confirmationToken(RAW_ONE);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toBe(rawHash);
    expect(token).toBe(biDashboardConfirmationToken(database, rawHash, [...SEED].reverse()));
    expect(token).not.toBe(confirmationToken("[]"));
    for (const change of [{ rowVersion: "AAAAAAAAB9M=" }, { menuCode: "INF99" }, { jsonType: "Otro" }, { active: false }]) {
      expect(token).not.toBe(biDashboardConfirmationToken(database, rawHash, [{ ...SEED[0], ...change }, ...SEED.slice(1)]));
    }
  });

  it("normaliza el servidor y su puerto por defecto, conserva el nombre SQL exacto y omite credenciales", () => {
    const rawHash = dashboardsFingerprint(RAW_ONE);
    const base = { ...database, server: "sql-qa.ejemplo.com" };
    const equivalent = CompanyDatabaseSchema.parse({ ...database, server: "  SQL-QA.EJEMPLO.COM,01433  ",
      databaseName: " DEMO-DB ", username: "otra_cuenta_qa", password: "credencial-ficticia-distinta" });
    const token = biDashboardConfirmationToken(base, rawHash, SEED);
    expect(token).toBe(biDashboardConfirmationToken(equivalent, rawHash, SEED));
    expect(token).not.toBe(biDashboardConfirmationToken({ ...base, databaseName: "demo-db" }, rawHash, SEED));
  });

  it("CA-05 base correcta con un código de tipo faltante: forma exacta del ejemplo databaseCheckOk", async () => {
    const db = fakeDatabase({ missingCodes: ["INF29"] });
    const typeStore = memoryStore();
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore });
    expect(result).toEqual({ ...examples.databaseCheckOk, fingerprint: confirmationToken(RAW_ONE) });
    expect(result.blocking).toBe(false);
    expect(db.sessions[0].inspect).toHaveBeenCalledWith(["INF", "INF2", "INF21", "INF25", "INF29"]);
  });

  it("CA-03 nunca llama apply y siempre cierra la sesión", async () => {
    const db = fakeDatabase();
    await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(db.sessions[0].closed).toBe(true);
  });

  it("CA-03 cierra la sesión aunque inspect falle, y traduce el error sin detalles", async () => {
    const db = fakeDatabase({ failInspect: Object.assign(new Error(`timeout ${SQL_SERVER} ${SQL_PASSWORD}`), { code: "ETIMEOUT" }) });
    const error = await rejection(checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.details).toMatchObject({ stage: "database", databaseChanged: false });
    expect(error.message).not.toContain(SQL_PASSWORD);
    expect(error.message).not.toContain("sql-qa.ejemplo.com");
    expect(db.sessions[0].closed).toBe(true);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
  });

  it("error de conexión → BiDashboardError con el mensaje traducido de databaseErrorMessage, stage database", async () => {
    const db = fakeDatabase({ failOpens: { 0: Object.assign(new Error(`Login failed for user 'lector_qa' ${SQL_PASSWORD}`), { code: "ELOGIN" }) } });
    const error = await rejection(checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.message).toBe("El servidor rechazó el usuario o la contraseña de SQL. Revíselos e intente de nuevo.");
    expect(error.status).toBe(400);
    expect(error.details).toMatchObject({ stage: "database", databaseChanged: false });
    expect(error.message).not.toContain(SQL_PASSWORD);
  });

  it("los chequeos van en el orden fijo y luego uno por tipo activo; los tipos inactivos no aparecen", async () => {
    const db = fakeDatabase();
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore({ 2: { active: false } }) });
    expect(result.checks.map((check) => check.key)).toEqual([
      "connection", "parametros_web", "dashboards_json", "tables", "write_permissions", "container_menu_codes", "menu_code:1", "menu_code:3",
    ]);
    expect(result.checks.every((check) => check.status === "ok")).toBe(true);
    expect(result.types).toEqual([
      { id: 1, name: "BI Contable", jsonType: "Contable", menuCode: "INF21", sortOrder: 1, available: true },
      { id: 3, name: "BI Inventarios", jsonType: "Inventario", menuCode: "INF29", sortOrder: 3, available: true },
    ]);
    expect(db.sessions[0].inspect).toHaveBeenCalledWith(["INF", "INF2", "INF21", "INF29"]);
  });

  it("los tipos salen en el orden de sortOrder", async () => {
    const db = fakeDatabase();
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore({ 1: { sortOrder: 9 } }) });
    expect(result.types.map((type) => type.id)).toEqual([2, 3, 1]);
    expect(result.checks.slice(6).map((check) => check.key)).toEqual(["menu_code:2", "menu_code:3", "menu_code:1"]);
  });

  it("base sin tableros: dashboards vacío y huella de NULL", async () => {
    const db = fakeDatabase({ raw: null });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(result.blocking).toBe(false);
    expect(result.dashboards).toEqual([]);
    expect(result.fingerprint).toBe(confirmationToken(null));
    expect(result.checks.find((check) => check.key === "dashboards_json")).toEqual({ key: "dashboards_json", status: "ok", message: "Lista de tableros actual: 0 tablero(s)." });
  });

  it("devuelve los tableros leídos en su orden con id, tipo y url (sin extra)", async () => {
    const raw = JSON.stringify([{ id: 4, tipo: "Contable", url: "https://app.powerbi.com/view?r=a", color: "x" }, { id: 2, tipo: "Otro", url: "https://app.powerbi.com/view?r=b" }]);
    const result = await checkBiDatabase(database, { openDatabase: fakeDatabase({ raw }).openDatabase, typeStore: memoryStore() });
    expect(result.dashboards).toEqual([
      { id: 4, tipo: "Contable", url: "https://app.powerbi.com/view?r=a" },
      { id: 2, tipo: "Otro", url: "https://app.powerbi.com/view?r=b" },
    ]);
    expect(result.fingerprint).toBe(confirmationToken(raw));
  });

  // CA-04: cada error de §3.2 con su mensaje exacto, blocking:true, fingerprint:"" y dashboards [].
  it.each([
    ["connection", { databaseName: "OTRA-DB" }, "El servidor abrió una base distinta a la solicitada. Revise el nombre de la base de datos."],
    ["parametros_web", { hasParametrosWeb: false, hasPowerBiColumn: false, parametrosRows: 0, rawJson: null }, "Esa base no tiene la tabla parametros_web. Revise que sea la base de SAG Web de la compañía."],
    ["parametros_web", { hasPowerBiColumn: false, rawJson: null }, "La tabla parametros_web no tiene la columna PowerBiTableros: esta base no tiene los tableros BI instalados. Corra primero los scripts web que la crean."],
    ["parametros_web", { parametrosRows: 2 }, "parametros_web tiene 2 filas y SAG Web usa una sola. Revise la base: no se cambió nada."],
    ["parametros_web", { parametrosRows: 0, rawJson: null }, "parametros_web tiene 0 filas y SAG Web usa una sola. Revise la base: no se cambió nada."],
    ["tables", { missingObjects: ["Menu_Web"] }, "Faltan en la base: Menu_Web. Actualice primero la base con los scripts de SAG Web."],
    ["write_permissions", { canUpdateParametros: false }, "El usuario de SQL no tiene permiso para actualizar parametros_web en esa base."],
    ["write_permissions", { canInsertPermissions: false }, "El usuario de SQL no tiene permiso para insertar en usuarios_permisos_web en esa base."],
  ] as const)("CA-04 %s: %j", async (key, inspection, message) => {
    const db = fakeDatabase({ inspection: inspection as Partial<BiInspection> });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(result.checks.find((check) => check.key === key)).toEqual({ key, status: "error", message });
    expect(result).toMatchObject({ blocking: true, fingerprint: "", dashboards: [] });
    expect(result.checks.map((check) => check.key).slice(0, 6)).toEqual([
      "connection", "parametros_web", "dashboards_json", "tables", "write_permissions", "container_menu_codes",
    ]);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(db.sessions[0].closed).toBe(true);
  });

  it("CA-04 si parametros_web falla, dashboards_json también queda en error con el mensaje fijo (forma del ejemplo databaseCheckBlocking)", async () => {
    const db = fakeDatabase({ inspection: { hasPowerBiColumn: false, rawJson: null } });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(result).toEqual(examples.databaseCheckBlocking);
  });

  it("CA-04 JSON ilegible → dashboards_json en error con el detalle", async () => {
    const db = fakeDatabase({ raw: '[{"id":1,"tipo":"Contable"' });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    const check = result.checks.find((item) => item.key === "dashboards_json")!;
    expect(check.status).toBe("error");
    expect(check.message).toMatch(/^La lista de tableros guardada en la base no se puede leer: .+\. Corríjala antes de continuar\.$/);
    expect(result.checks.find((item) => item.key === "parametros_web")!.status).toBe("ok");
    expect(result).toMatchObject({ blocking: true, fingerprint: "", dashboards: [] });
  });

  it("CA-04 faltan varias tablas o columnas: las nombra todas", async () => {
    const db = fakeDatabase({ inspection: { missingObjects: ["usuarios.ss_login_web", "terceros"] } });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    const check = result.checks.find((item) => item.key === "tables")!;
    expect(check.status).toBe("error");
    expect(check.message).toMatch(/^Faltan en la base: .+\. Actualice primero la base con los scripts de SAG Web\.$/);
    expect(check.message).toContain("usuarios.ss_login_web");
    expect(check.message).toContain("terceros");
    expect(result.blocking).toBe(true);
  });

  it("CA-04 sin permiso para ninguna de las dos escrituras: nombra las dos", async () => {
    const db = fakeDatabase({ inspection: { canUpdateParametros: false, canInsertPermissions: false } });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    const check = result.checks.find((item) => item.key === "write_permissions")!;
    expect(check.status).toBe("error");
    expect(check.message).toMatch(/^El usuario de SQL no tiene permiso para .+ en esa base\.$/);
    expect(check.message).toContain("actualizar parametros_web");
    expect(check.message).toContain("insertar en usuarios_permisos_web");
  });

  it.each([
    [["INF2"], "Faltan las opciones de menú INF2 en Menu_Web. Corra primero el script de menú de SAG Web."],
    [["INF"], "Faltan las opciones de menú INF en Menu_Web. Corra primero el script de menú de SAG Web."],
  ])("CA-04 contenedores faltantes %j", async (missingCodes, message) => {
    const db = fakeDatabase({ missingCodes: [...missingCodes] });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(result.checks.find((item) => item.key === "container_menu_codes")).toEqual({ key: "container_menu_codes", status: "error", message });
    expect(result).toMatchObject({ blocking: true, fingerprint: "", dashboards: [] });
  });

  it("CA-04 faltan INF e INF2: nombra los dos", async () => {
    const db = fakeDatabase({ missingCodes: ["INF", "INF2"] });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    const check = result.checks.find((item) => item.key === "container_menu_codes")!;
    expect(check.status).toBe("error");
    expect(check.message).toMatch(/^Faltan las opciones de menú .*INF.*INF2.* en Menu_Web\. Corra primero el script de menú de SAG Web\.$/);
  });

  it("CA-05 ningún código de tipo existe: todos warn, ninguno error, no bloquea", async () => {
    const db = fakeDatabase({ missingCodes: ["INF21", "INF25", "INF29"] });
    const result = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    const typeChecks = result.checks.filter((check) => check.key.startsWith("menu_code:"));
    expect(typeChecks.map((check) => check.status)).toEqual(["warn", "warn", "warn"]);
    expect(typeChecks[0].message).toBe("No existe la opción de menú INF21 (BI Contable): ese tipo no se podrá escoger en esta base.");
    expect(result.blocking).toBe(false);
    expect(result.fingerprint).toBe(confirmationToken(RAW_ONE));
    expect(result.types.every((type) => type.available === false)).toBe(true);
  });
});

// ================================================================== listBiUsers
describe("listBiUsers", () => {
  it("CA-03/CA-16 pide hasta 5.000 usuarios, devuelve la forma del contrato, no escribe y cierra", async () => {
    const db = fakeDatabase();
    const result = await listBiUsers(database, { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(result).toEqual(examples.users);
    expect(db.sessions[0].listUsers).toHaveBeenCalledWith(BI_LIMITS.maxUsersListed);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(db.sessions[0].closed).toBe(true);
  });

  it("CA-03 cierra la sesión aunque listUsers falle", async () => {
    const db = fakeDatabase();
    db.openDatabase.mockImplementationOnce(async () => {
      const session = {
        closed: false,
        inspect: vi.fn(), apply: vi.fn(), readDashboardsRaw: vi.fn(),
        listUsers: vi.fn(async () => { throw Object.assign(new Error("ESOCKET"), { code: "ESOCKET" }); }),
        close: vi.fn(async () => { session.closed = true; }),
      };
      db.sessions.push(session as never);
      return session as never;
    });
    const error = await rejection(listBiUsers(database, { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.details).toMatchObject({ stage: "database", databaseChanged: false });
    expect(db.sessions[0].closed).toBe(true);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
  });

  it("conserva truncated:true", async () => {
    const db = fakeDatabase({ users: { users: examples.users.users.slice(0, 1), truncated: true } });
    expect(await listBiUsers(database, { openDatabase: db.openDatabase, typeStore: memoryStore() })).toEqual({ users: examples.users.users.slice(0, 1), truncated: true });
  });
});

// ================================================================== applyBiDashboards
describe("applyBiDashboards", () => {
  const expectedJson = JSON.stringify([{ id: 2, tipo: "Contable", url: URL_A }, { id: 1, tipo: "Comercial", url: URL_B }]);

  it("CA-09 envía a la sesión el plan exacto y devuelve la forma de applyOk sin auditRecorded", async () => {
    const db = fakeDatabase();
    const typeStore = memoryStore();
    const result = await applyBiDashboards(applyInput({ userIds: [101, 103, 101, 103] }), { openDatabase: db.openDatabase, typeStore });
    expect(db.plans).toHaveLength(1);
    const plan = db.plans[0];
    expect(plan.expectedFingerprint).toBe(dashboardsFingerprint(RAW_ONE));
    expect(plan.newJson).toBe(expectedJson);
    expect(plan.menuCodes).toEqual(["INF", "INF2", "INF21", "INF25"]);
    expect([...plan.userIds].sort((a, b) => a - b)).toEqual([101, 103]);
    const { auditRecorded: _ignored, ...withoutAudit } = examples.applyOk;
    expect(result).toEqual(withoutAudit);
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("CA-09 sin usuarios: userIds vacío, igual escribe los enlaces", async () => {
    const db = fakeDatabase({ outcome: { permissionsInserted: 0, targets: 0 } });
    const result = await applyBiDashboards(applyInput({ userIds: [] }), { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(db.plans[0].userIds).toEqual([]);
    expect(result).toMatchObject({ databaseChanged: true, permissionsInserted: 0, usersAffected: 0 });
  });

  it("CA-09 un solo tipo: menuCodes = INF, INF2 y su código; el orden sigue los tipos activos", async () => {
    const db = fakeDatabase({ raw: null });
    await applyBiDashboards(applyInput({ dashboards: [{ typeId: 3, url: URL_A }] }, null), { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(db.plans[0].menuCodes).toEqual(["INF", "INF2", "INF29"]);
    expect(db.plans[0].newJson).toBe(JSON.stringify([{ id: 1, tipo: "Inventario", url: URL_A }]));
  });

  it("CA-09 escribe el enlace ya normalizado (RN-04)", async () => {
    const db = fakeDatabase({ raw: null });
    const messy = ` "${URL_A.replace("https://", "http://")}" `;
    await applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url: messy }] }, null), { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(db.plans[0].newJson).toBe(JSON.stringify([{ id: 1, tipo: "Contable", url: URL_A }]));
  });

  it("M1 (§16.2) escribe parsed.href: host en mayúsculas en minúsculas y segmentos .. resueltos", async () => {
    const db = fakeDatabase({ raw: null });
    const upper = URL_A.replace("https://app.powerbi.com/view", "https://APP.PowerBI.com/reports/../view");
    await applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url: upper }] }, null), { openDatabase: db.openDatabase, typeStore: memoryStore() });
    expect(db.plans[0].newJson).toBe(JSON.stringify([{ id: 1, tipo: "Contable", url: URL_A }]));
  });

  it.each([
    ["</script>", `${URL_A}</script><script>alert(1)</script>`],
    ["comilla doble", `${URL_A}"x`],
    ["barra invertida antes de @", "https://app.powerbi.com\\@evil.com/view?r=a"],
    ["carácter de control", `${URL_A}\u0001`],
  ])("M1 (§16.2) enlace con %s → 400 caracteres no permitidos, sin abrir la base", async (_name, url) => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url }] }), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(400);
    expect(error.message).toBe("El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.");
    expect(db.openDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ["puerto explícito", "https://app.powerbi.com:8443/view?r=a"],
    ["usuario y contraseña", "https://u:p@app.powerbi.com/view?r=a"],
  ])("M1 (§16.2) enlace con %s → 400 «No es un enlace de Power BI.»", async (_name, url) => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url }] }), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(400);
    expect(error.message).toBe("No es un enlace de Power BI.");
    expect(db.openDatabase).not.toHaveBeenCalled();
  });

  it("éxito: marca como usados los tipos aplicados", async () => {
    const db = fakeDatabase();
    const typeStore = memoryStore();
    await applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore });
    expect(typeStore.reserveForApply).toHaveBeenCalledExactlyOnceWith(
      SEED.slice(0, 2).map(({ id, rowVersion }) => ({ id, rowVersion })),
    );
    expect(typeStore.reserveForApply.mock.invocationCallOrder[0]).toBeLessThan(db.sessions[0].apply.mock.invocationCallOrder[0]);
  });

  it("si la reserva durable falla → 503 sin escribir en la compañía", async () => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore({}, { failReservation: true }) }));
    expect(error).toMatchObject({ status: 503, details: { stage: "database", databaseChanged: false } });
    expect(error.message).not.toContain("store caído");
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("rechaza una versión que cambió tras leer el catálogo, sin reservar las demás ni escribir en la compañía", async () => {
    const db = fakeDatabase();
    const typeStore = memoryStore();
    vi.mocked(typeStore.list).mockImplementationOnce(async () => {
      const snapshot = typeStore.types.map((type) => ({ ...type }));
      typeStore.types[1].rowVersion = "AAAAAAAAB9M=";
      return snapshot;
    });
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error).toMatchObject({ status: 409, details: { stage: "validation", databaseChanged: false, unavailableTypeIds: [2] } });
    expect(typeStore.types.every(({ used }) => !used)).toBe(true);
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
  });

  it("rechaza aplicar si el código de menú cambió después de que el usuario revisó la conexión", async () => {
    const db = fakeDatabase();
    const typeStore = memoryStore();
    const checked = await checkBiDatabase(database, { openDatabase: db.openDatabase, typeStore });
    typeStore.types[0].menuCode = "INF99";
    typeStore.types[0].rowVersion = "AAAAAAAAB9M=";
    const error = await rejection(applyBiDashboards(applyInput({ confirmationToken: checked.fingerprint }), {
      openDatabase: db.openDatabase, typeStore,
    }));
    expect(error).toMatchObject({ status: 409, details: { stage: "confirmation", stale: true, databaseChanged: false } });
    expect(typeStore.reserveForApply).not.toHaveBeenCalled();
    expect(db.plans).toEqual([]);
  });

  it.each([
    { server: "otra-compania.ejemplo.com,54103", databaseName: "DEMO-DB" },
    { server: SQL_SERVER, databaseName: "OTRA-DB" },
    { server: "sql-qa.ejemplo.com,54104", databaseName: "DEMO-DB" },
  ])("rechaza confirmar un destino distinto con el mismo JSON y catálogo: %j", async (destination) => {
    const original = fakeDatabase();
    const other = fakeDatabase({ inspection: { databaseName: destination.databaseName } });
    const typeStore = memoryStore();
    const checked = await checkBiDatabase(database, { openDatabase: original.openDatabase, typeStore });
    const error = await rejection(applyBiDashboards(applyInput({
      database: { ...database, ...destination }, confirmationToken: checked.fingerprint,
    }), { openDatabase: other.openDatabase, typeStore }));
    expect(error).toMatchObject({ status: 409, details: { stage: "confirmation", stale: true, databaseChanged: false } });
    expect(typeStore.reserveForApply).not.toHaveBeenCalled();
    expect(other.plans).toEqual([]);
    expect(other.state.raw).toBe(RAW_ONE);
  });

  // ---------------------------------------------------------------- CA-10
  it("CA-10 huella distinta → 409 stale, stage confirmation, databaseChanged:false; nada escrito ni marcado", async () => {
    const db = fakeDatabase();
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput({ confirmationToken: confirmationToken("[]") }), { openDatabase: db.openDatabase, typeStore }));
    expect(error.status).toBe(409);
    expect(error.message).toBe(STALE);
    expect(error.details).toMatchObject({ stale: true, stage: "confirmation", databaseChanged: false });
    expect(db.state.raw).toBe(RAW_ONE);
    expect(typeStore.reserveForApply).not.toHaveBeenCalled();
    expect(allClosed(db.sessions)).toBe(true);
  });

  // ---------------------------------------------------------------- CA-11
  it("CA-11 error durante apply → databaseChanged:false, sin detalles técnicos, con tipos protegidos", async () => {
    const db = fakeDatabase({ applyError: Object.assign(new Error(`deadlock on ${SQL_SERVER} pwd=${SQL_PASSWORD}`), { number: 1205 }) });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error.details).toMatchObject({ databaseChanged: false, stage: "database" });
    expect(error.message).not.toContain(SQL_PASSWORD);
    expect(error.message).not.toContain("sql-qa.ejemplo.com");
    expect(error.message).not.toContain("deadlock");
    expect(typeStore.types.map(({ used }) => used)).toEqual([true, true, false]);
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("CA-11 un BiDashboardError de la sesión conserva su estado y mensaje y añade databaseChanged:false", async () => {
    const db = fakeDatabase({ applyError: new BiDashboardError("Falta la opción de menú INF25 en esa base. No se cambió nada.", 409) });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error.status).toBe(409);
    expect(error.message).toBe("Falta la opción de menú INF25 en esa base. No se cambió nada.");
    expect(error.details).toMatchObject({ databaseChanged: false, stage: "database" });
    expect(typeStore.reserveForApply).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------- CA-12
  it("CA-12 COMMIT incierto aunque coincida el JSON → 502 sin atribuir el cambio ni inventar conteos", async () => {
    const db = fakeDatabase({ commitUnknown: "applied" });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error).toMatchObject({ status: 502, details: { stage: "commit", databaseChanged: "unknown" } });
    expect(error.details).not.toHaveProperty("permissionsInserted");
    expect(error.details).not.toHaveProperty("usersAffected");
    expect(db.state.raw).toBe(db.plans[0].newJson);
    expect(db.openDatabase).toHaveBeenCalledTimes(1);
    expect(typeStore.types.map(({ used }) => used)).toEqual([true, true, false]);
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("B3 (§16.4) COMMIT incierto cuando newJson es igual al JSON leído al inicio → 502 databaseChanged:\"unknown\" aunque la relectura coincida", async () => {
    const raw = JSON.stringify([{ id: 1, tipo: "Contable", url: URL_A }]);
    const db = fakeDatabase({ raw, commitUnknown: "applied" });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url: URL_A }] }, raw), { openDatabase: db.openDatabase, typeStore }));
    expect(db.plans[0].newJson).toBe(raw);
    expect(error.status).toBe(502);
    expect(error.message).toBe(COMMIT_UNKNOWN);
    expect(error.details).toMatchObject({ stage: "commit", databaseChanged: "unknown" });
    expect(typeStore.types.map(({ used }) => used)).toEqual([true, false, false]);
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("CA-12 COMMIT incierto aunque el JSON no cambió → 502 databaseChanged:\"unknown\"", async () => {
    const db = fakeDatabase({ commitUnknown: "not-applied" });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error.status).toBe(502);
    expect(error.message).toBe(COMMIT_UNKNOWN);
    expect(error.details).toMatchObject({ stage: "commit", databaseChanged: "unknown" });
    expect(db.openDatabase).toHaveBeenCalledTimes(1);
    expect(db.state.raw).toBe(RAW_ONE);
    expect(typeStore.types.map(({ used }) => used)).toEqual([true, true, false]);
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("CA-12 COMMIT incierto → 502 sin intentar volver a abrir", async () => {
    const db = fakeDatabase({ commitUnknown: "applied", failOpens: { 1: Object.assign(new Error("ESOCKET"), { code: "ESOCKET" }) } });
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(502);
    expect(error.message).toBe(COMMIT_UNKNOWN);
    expect(error.details).toMatchObject({ stage: "commit", databaseChanged: "unknown" });
    expect(db.openDatabase).toHaveBeenCalledTimes(1);
  });

  it("CA-12 COMMIT incierto → 502 sin consultar un indicador no concluyente", async () => {
    const db = fakeDatabase({ commitUnknown: "applied", failRead: true });
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(502);
    expect(error.details).toMatchObject({ stage: "commit", databaseChanged: "unknown" });
    expect(db.sessions[0].readDashboardsRaw).not.toHaveBeenCalled();
    expect(allClosed(db.sessions)).toBe(true);
  });

  // ---------------------------------------------------------------- CA-14
  it("CA-14 usuarios que ya no son válidos → 409 con invalidUserIds (forma de applyInvalidUsers)", async () => {
    const db = fakeDatabase({ invalidUserIds: [103] });
    const typeStore = memoryStore();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore }));
    expect(error.status).toBe(409);
    expect({ error: error.message, ...error.details }).toEqual(examples.applyInvalidUsers);
    expect(typeStore.reserveForApply).toHaveBeenCalledTimes(1);
  });

  it("CA-14 tipo inexistente → 409 unavailableTypeIds sin abrir la base", async () => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url: URL_A }, { typeId: 99, url: URL_B }] }), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(409);
    expect(error.details.unavailableTypeIds).toEqual([99]);
    expect(db.openDatabase).not.toHaveBeenCalled();
  });

  it("CA-14 tipo inactivo → 409 unavailableTypeIds sin abrir la base", async () => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore({ 2: { active: false } }) }));
    expect(error.status).toBe(409);
    expect(error.details.unavailableTypeIds).toEqual([2]);
    expect(db.openDatabase).not.toHaveBeenCalled();
  });

  it("CA-14 código de menú del tipo que no existe en esa base → 409 unavailableTypeIds sin escribir", async () => {
    const db = fakeDatabase({ missingCodes: ["INF25"] });
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(409);
    expect(error.details).toMatchObject({ unavailableTypeIds: [2], databaseChanged: false });
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(allClosed(db.sessions)).toBe(true);
  });

  it("chequeo bloqueante al aplicar → 409 stage database con el primer mensaje de error, sin escribir", async () => {
    const db = fakeDatabase({ inspection: { hasPowerBiColumn: false, rawJson: null } });
    const error = await rejection(applyBiDashboards(applyInput(), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(409);
    expect(error.message).toBe("La tabla parametros_web no tiene la columna PowerBiTableros: esta base no tiene los tableros BI instalados. Corra primero los scripts web que la crean.");
    expect(error.details).toMatchObject({ stage: "database", databaseChanged: false });
    expect(db.sessions[0].apply).not.toHaveBeenCalled();
    expect(allClosed(db.sessions)).toBe(true);
  });

  // ---------------------------------------------------------------- CA-15
  it("CA-15 typeId repetido → 400 stage validation sin abrir la base", async () => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url: URL_A }, { typeId: 1, url: URL_B }] }), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(400);
    expect(error.details).toMatchObject({ stage: "validation" });
    expect(db.openDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ["https://app.powerbi.com/groups/me/reports/abc", "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=)."],
    ["https://evil.example.com/view?r=abc", "No es un enlace de Power BI."],
    ["   ", "Pegue el enlace del tablero."],
    ["https://app.powerbi.com/view?r=abc'def", "El enlace no puede tener comillas simples."],
  ])("CA-15 URL inválida %j → 400 con el mensaje de normalizeDashboardUrl, sin abrir la base", async (url, message) => {
    const db = fakeDatabase();
    const error = await rejection(applyBiDashboards(applyInput({ dashboards: [{ typeId: 1, url }] }), { openDatabase: db.openDatabase, typeStore: memoryStore() }));
    expect(error.status).toBe(400);
    expect(error.message).toBe(message);
    expect(db.openDatabase).not.toHaveBeenCalled();
  });
});
