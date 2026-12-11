import { readFileSync } from "node:fs";
import { HttpRequest, type HttpResponseInit } from "@azure/functions";
import { describe, expect, it, vi } from "vitest";
import {
  BiDashboardError,
  type AuditWriter,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiTypesActor,
} from "../lib/biDashboardContract";
import { createBiDashboardTypeHandlers } from "../functions/biDashboardTypes";

/*
  Tipos de tablero BI (ESPEC §7, §8). CA-18.
  Handlers + servicio (biDashboardTypesService, usado por los handlers) sobre un BiDashboardTypeStore
  en memoria que cumple el contrato del puerto (unicidad, rowVersion, tipo usado y reorder → 409/400).
*/

const examples = JSON.parse(readFileSync(new URL("../../../docs/tableros-bi/contract-examples.json", import.meta.url), "utf8"));

const DUPLICATE = "Ya existe un tipo con ese texto en la lista o ese código de menú.";
const USED = "Este tipo ya se usó: el texto en la lista no se puede cambiar porque SAG Web dejaría de encontrar los tableros ya escritos.";
const STALE = "Otra persona cambió este tipo. Recargue la página.";
const UNKNOWN_KEYS = "La solicitud trae datos que no se esperan.";

const ACTOR: BiTypesActor = { id: "user-qa", email: "qa@ejemplo.com", canManageTypes: true };

function memoryStore(seed: BiDashboardType[] = examples.types.types) {
  const types: BiDashboardType[] = seed.map((type) => ({ ...type }));
  let version = 2000;
  const nextVersion = () => Buffer.from((++version).toString(16).padStart(16, "0"), "hex").toString("base64");
  const sorted = () => [...types].sort((a, b) => a.sortOrder - b.sortOrder).map((type) => ({ ...type }));
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const assertUnique = (input: { jsonType: string; menuCode: string }, exceptId?: number) => {
    if (types.some((type) => type.id !== exceptId && (same(type.jsonType, input.jsonType) || same(type.menuCode, input.menuCode)))) {
      throw new BiDashboardError(DUPLICATE, 409);
    }
  };
  const store: BiDashboardTypeStore & { types: BiDashboardType[] } = {
    types,
    list: vi.fn(async () => sorted()),
    create: vi.fn(async (input: { name: string; jsonType: string; menuCode: string }) => {
      assertUnique(input);
      const created: BiDashboardType = {
        id: Math.max(0, ...types.map((type) => type.id)) + 1,
        sortOrder: Math.max(0, ...types.map((type) => type.sortOrder)) + 1,
        ...input, active: true, used: false, rowVersion: nextVersion(),
      };
      types.push(created);
      return { ...created };
    }),
    update: vi.fn(async (id: number, input: { name: string; jsonType: string; menuCode: string; active: boolean; rowVersion: string }) => {
      const current = types.find((type) => type.id === id);
      if (!current) throw new BiDashboardError("No se encontró el tipo.", 404);
      if (current.rowVersion !== input.rowVersion) throw new BiDashboardError(STALE, 409);
      if (current.used && current.jsonType !== input.jsonType) throw new BiDashboardError(USED, 409);
      assertUnique(input, id);
      Object.assign(current, { name: input.name, jsonType: input.jsonType, menuCode: input.menuCode, active: input.active, rowVersion: nextVersion() });
      return { ...current };
    }),
    reorder: vi.fn(async (ids: number[]) => {
      const existing = types.map((type) => type.id).sort((a, b) => a - b);
      const sent = [...ids].sort((a, b) => a - b);
      if (sent.length !== existing.length || sent.some((id, index) => id !== existing[index])) {
        throw new BiDashboardError("La lista de tipos cambió. Recargue la página.", 400);
      }
      ids.forEach((id, index) => { types.find((type) => type.id === id)!.sortOrder = index + 1; });
      return sorted();
    }),
    reserveForApply: vi.fn(async () => undefined),
  };
  return store;
}

type AuditEntry = Parameters<AuditWriter>[0];
function setup(options: { actor?: BiTypesActor | null; store?: ReturnType<typeof memoryStore>; auditFails?: boolean } = {}) {
  const store = options.store ?? memoryStore();
  const entries: AuditEntry[] = [];
  const audit = vi.fn(async (entry: AuditEntry) => {
    entries.push(entry);
    if (options.auditFails) throw new Error("auditoría caída");
  });
  const authenticate = vi.fn(async () => (options.actor === undefined ? ACTOR : options.actor));
  const handlers = createBiDashboardTypeHandlers({ authenticate, store, audit });
  return { handlers, store, audit, entries };
}

function req(method: string, body?: unknown, params: Record<string, string> = {}) {
  const path = params.id ? `configuration/bi-dashboard-types/${params.id}` : "configuration/bi-dashboard-types";
  return new HttpRequest({ method, url: `https://qa.invalid/api/${path}`, params, ...(body === undefined ? {} : { body: { string: JSON.stringify(body) } }) });
}

const header = (response: HttpResponseInit, name: string) => new Headers(response.headers as ConstructorParameters<typeof Headers>[0]).get(name);
const typeTwo = () => examples.types.types[1] as BiDashboardType; // BI Comercial, no usado
const typeOne = () => examples.types.types[0] as BiDashboardType; // BI Contable, usado
const updateBody = (type: BiDashboardType, changes: Record<string, unknown> = {}) => ({
  name: type.name, jsonType: type.jsonType, menuCode: type.menuCode, active: type.active, rowVersion: type.rowVersion, ...changes,
});

describe("CA-18 autorización", () => {
  const calls: Array<[string, (h: ReturnType<typeof setup>["handlers"]) => Promise<HttpResponseInit>]> = [
    ["list", (h) => h.list(req("GET"))],
    ["create", (h) => h.create(req("POST", { name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33" }))],
    ["update", (h) => h.update(req("PATCH", updateBody(typeTwo()), { id: "2" }))],
    ["reorder", (h) => h.reorder(req("PUT", { ids: [3, 2, 1] }))],
  ];

  it.each(calls)("sin sesión: %s → 401 sin tocar el store", async (_name, call) => {
    const context = setup({ actor: null });
    const response = await call(context.handlers);
    expect(response.status).toBe(401);
    expect(response.jsonBody).toEqual({ error: "No autenticado." });
    for (const fn of [context.store.list, context.store.create, context.store.update, context.store.reorder]) expect(fn).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });

  it.each(calls)("sin permiso de tipos: %s → 403 sin tocar el store", async (_name, call) => {
    const context = setup({ actor: { ...ACTOR, canManageTypes: false } });
    const response = await call(context.handlers);
    expect(response.status).toBe(403);
    for (const fn of [context.store.list, context.store.create, context.store.update, context.store.reorder]) expect(fn).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });
});

describe("CA-18 listar", () => {
  it("200 = ejemplo types (todos, activos e inactivos, en orden) con Cache-Control no-store", async () => {
    const context = setup({ store: memoryStore([...examples.types.types].reverse()) });
    const response = await context.handlers.list(req("GET"));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toEqual(examples.types);
    expect(header(response, "Cache-Control")).toBe("no-store");
    expect(header(response, "X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("CA-18 crear", () => {
  it("recorta, pasa el código a mayúsculas, responde 201 con el tipo y audita", async () => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "  BI Nómina ", jsonType: " Nomina ", menuCode: " inf33 " }));
    expect(response.status).toBe(201);
    expect(context.store.create).toHaveBeenCalledWith({ name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33" }, ACTOR.id);
    expect(response.jsonBody).toMatchObject({ id: 4, name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33", sortOrder: 4, active: true, used: false });
    expect(typeof (response.jsonBody as BiDashboardType).rowVersion).toBe("string");
    expect(context.entries.map((entry) => entry.action)).toEqual(["bi_dashboard_type_created"]);
    expect(context.entries[0]).toMatchObject({ performedBy: ACTOR.id, performedByEmail: ACTOR.email });
  });

  it("acepta los límites exactos: nombre de 80, tipo de 50 y código INF + 6 dígitos", async () => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "N".repeat(80), jsonType: "T".repeat(50), menuCode: "INF123456" }));
    expect(response.status).toBe(201);
  });

  it.each([
    ["nombre vacío", { name: "" }],
    ["nombre solo espacios", { name: "   " }],
    ["nombre de 81", { name: "N".repeat(81) }],
    ["tipo vacío", { jsonType: " " }],
    ["tipo de 51", { jsonType: "T".repeat(51) }],
    ["tipo con comilla doble", { jsonType: 'Nom"ina' }],
    ["tipo con comilla simple", { jsonType: "Nom'ina" }],
    ["tipo con barra invertida", { jsonType: "Nom\\ina" }],
    ["código vacío", { menuCode: "" }],
    ["código INF (contenedor)", { menuCode: "INF" }],
    ["código INF2 (contenedor)", { menuCode: "INF2" }],
    ["código inf2 en minúsculas (contenedor)", { menuCode: " inf2 " }],
    ["código que no empieza por INF", { menuCode: "MNU21" }],
    ["código con letras al final", { menuCode: "INF21A" }],
    ["código con 7 dígitos", { menuCode: "INF1234567" }],
    ["código con espacio interno", { menuCode: "INF 21" }],
  ])("%s → 400 con un mensaje, sin llamar al store", async (_name, changes) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33", ...changes }));
    expect(response.status).toBe(400);
    expect(typeof (response.jsonBody as { error: unknown }).error).toBe("string");
    expect(((response.jsonBody as { error: string }).error).length).toBeGreaterThan(0);
    expect(context.store.create).not.toHaveBeenCalled();
    expect(context.audit).not.toHaveBeenCalled();
  });

  const JSON_TYPE_MESSAGE = "Escriba el tipo en la lista (máximo 50 caracteres, sin comillas).";

  it.each([
    ["signo <", "Ven<tas"],
    ["signo >", "Ven>tas"],
    ["etiqueta script", "<script>"],
    ["ampersand", "Ventas & Costos"],
    ["tabulador interno", "Ven\ttas"],
    ["carácter de control BEL", "Ven\u0007tas"],
    ["carácter NUL", "Ven\u0000tas"],
    ["barra", "Ventas/Costos"],
    ["punto y coma", "Ventas;"],
  ])("B1 (§16.3) jsonType con %s → 400 con el mensaje del campo, sin llamar al store", async (_name, jsonType) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nómina", jsonType, menuCode: "INF33" }));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: JSON_TYPE_MESSAGE });
    expect(context.store.create).not.toHaveBeenCalled();
  });

  it.each([
    ["tildes y ñ", "Gestión Diseño Ñandú"],
    ["dígitos", "Ventas2026"],
    ["espacio", "Talento Humano"],
    ["guion, guion bajo, punto y paréntesis", "Costo-neto_v2.(final)"],
    ["Citas", "Citas"],
  ])("B1 (§16.3) jsonType con %s es válido → 201", async (_name, jsonType) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nuevo", jsonType, menuCode: "INF33" }));
    expect(response.status).toBe(201);
    expect(context.store.create).toHaveBeenCalledWith({ name: "BI Nuevo", jsonType, menuCode: "INF33" }, ACTOR.id);
  });

  it.each([
    ["marca combinante invisible (U+034F)", "Conta͏ble"],
    ["selector de variación (U+FE0F)", "Contable️"],
    ["solo marcas combinantes", "́́́"],
    ["letras de ancho completo", "Ｃｏｎｔａｂｌｅ"],
    ["o cirílica", "Cоntable"],
    ["empieza por guion", "-Contable"],
  ])("L-1 (§17.3) jsonType con %s → 400", async (_name, jsonType) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nómina", jsonType, menuCode: "INF33" }));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: JSON_TYPE_MESSAGE });
    expect(context.store.create).not.toHaveBeenCalled();
  });

  it("L-1 (§17.3) jsonType con tilde descompuesta se guarda en NFC", async () => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nómina", jsonType: "Nómina".normalize("NFD"), menuCode: "INF33" }));
    expect(response.status).toBe(201);
    expect(context.store.create).toHaveBeenCalledWith({ name: "BI Nómina", jsonType: "Nómina", menuCode: "INF33" }, ACTOR.id);
  });

  it("B1 (§16.3) también al editar: jsonType con < → 400", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo(), { jsonType: "Com<ercial" }), { id: "2" }));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: JSON_TYPE_MESSAGE });
    expect(context.store.update).not.toHaveBeenCalled();
  });

  it.each([
    ["llave de más", { name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33", active: false }],
    ["intenta fijar el orden", { name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33", sortOrder: 1 }],
  ])("%s → 400 «La solicitud trae datos que no se esperan.»", async (_name, body) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", body));
    expect(response.status).toBe(400);
    expect(response.jsonBody).toMatchObject({ error: UNKNOWN_KEYS });
    expect(context.store.create).not.toHaveBeenCalled();
  });

  it.each([
    ["mismo tipo en la lista sin distinguir mayúsculas", { jsonType: "contable", menuCode: "INF33" }],
    ["mismo código de menú", { jsonType: "Nomina", menuCode: "inf25" }],
    ["mismo tipo que uno inactivo", { jsonType: "Inventario", menuCode: "INF33" }],
    ["mismo código que uno inactivo", { jsonType: "Nomina", menuCode: "INF29" }],
  ])("duplicado (%s) → 409 con el mensaje de la ESPEC y no crea", async (_name, changes) => {
    const context = setup();
    const response = await context.handlers.create(req("POST", { name: "BI Nuevo", ...changes }));
    expect(response.status).toBe(409);
    expect(response.jsonBody).toMatchObject({ error: DUPLICATE });
    expect(context.store.types).toHaveLength(3);
  });

  it("si la auditoría falla el tipo queda creado (no se revierte)", async () => {
    const context = setup({ auditFails: true });
    const response = await context.handlers.create(req("POST", { name: "BI Nómina", jsonType: "Nomina", menuCode: "INF33" }));
    expect(response.status).toBe(201);
    expect(context.store.types.map((type) => type.jsonType)).toContain("Nomina");
  });
});

describe("CA-18 editar", () => {
  it("edita nombre, código y estado; 200 con el tipo y auditoría bi_dashboard_type_updated", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo(), { name: " BI Ventas ", menuCode: "inf26", active: false }), { id: "2" }));
    expect(response.status).toBe(200);
    expect(context.store.update).toHaveBeenCalledWith(2, expect.objectContaining({ name: "BI Ventas", jsonType: "Comercial", menuCode: "INF26", active: false, rowVersion: typeTwo().rowVersion }), ACTOR.id);
    expect(response.jsonBody).toMatchObject({ id: 2, name: "BI Ventas", menuCode: "INF26", active: false });
    expect(context.entries.map((entry) => entry.action)).toEqual(["bi_dashboard_type_updated"]);
  });

  it("un tipo usado puede cambiar de nombre y desactivarse", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeOne(), { name: "BI Contabilidad", active: false }), { id: "1" }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toMatchObject({ id: 1, name: "BI Contabilidad", jsonType: "Contable", active: false, used: true });
  });

  it("cambiar el tipo en la lista de un tipo usado → 409 con el mensaje de la ESPEC", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeOne(), { jsonType: "Contabilidad" }), { id: "1" }));
    expect(response.status).toBe(409);
    expect(response.jsonBody).toMatchObject({ error: USED });
    expect(context.store.types[0].jsonType).toBe("Contable");
  });

  it("un tipo no usado sí puede cambiar el tipo en la lista", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo(), { jsonType: "Ventas" }), { id: "2" }));
    expect(response.status).toBe(200);
    expect(response.jsonBody).toMatchObject({ id: 2, jsonType: "Ventas" });
  });

  it("rowVersion distinto → 409 «Otra persona cambió este tipo. Recargue la página.»", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo(), { name: "BI X", rowVersion: "AAAAAAAAAAE=" }), { id: "2" }));
    expect(response.status).toBe(409);
    expect(response.jsonBody).toMatchObject({ error: STALE });
    expect(context.store.types[1].name).toBe("BI Comercial");
  });

  it("duplicado contra otro tipo → 409", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo(), { menuCode: "INF21" }), { id: "2" }));
    expect(response.status).toBe(409);
    expect(response.jsonBody).toMatchObject({ error: DUPLICATE });
  });

  it("tipo inexistente → 404", async () => {
    const context = setup();
    const response = await context.handlers.update(req("PATCH", updateBody(typeTwo()), { id: "99" }));
    expect(response.status).toBe(404);
  });

  it.each([
    ["sin rowVersion", { rowVersion: undefined }],
    ["sin active", { active: undefined }],
    ["llave de más", { used: false }],
    ["código contenedor", { menuCode: "INF2" }],
    ["tipo con comillas", { jsonType: 'Com"ercial' }],
  ])("%s → 400 sin llamar al store", async (_name, changes) => {
    const context = setup();
    const body = JSON.parse(JSON.stringify(updateBody(typeTwo(), changes)));
    const response = await context.handlers.update(req("PATCH", body, { id: "2" }));
    expect(response.status).toBe(400);
    expect(context.store.update).not.toHaveBeenCalled();
  });
});

describe("CA-18 reordenar", () => {
  it("con todos los ids → 200 TypesResponse en el orden nuevo y auditoría bi_dashboard_types_reordered", async () => {
    const context = setup();
    const response = await context.handlers.reorder(req("PUT", { ids: [3, 1, 2] }));
    expect(response.status).toBe(200);
    const body = response.jsonBody as { types: BiDashboardType[] };
    expect(body.types.map((type) => [type.id, type.sortOrder])).toEqual([[3, 1], [1, 2], [2, 3]]);
    expect(context.store.reorder).toHaveBeenCalledWith([3, 1, 2], ACTOR.id);
    expect(context.entries.map((entry) => entry.action)).toEqual(["bi_dashboard_types_reordered"]);
  });

  it.each([
    ["incompleto", [1, 2]],
    ["con un id que no existe", [1, 2, 3, 4]],
    ["con un id repetido", [1, 1, 2, 3]],
  ])("%s → 400 y el orden no cambia", async (_name, ids) => {
    const context = setup();
    const response = await context.handlers.reorder(req("PUT", { ids }));
    expect(response.status).toBe(400);
    expect(context.store.types.map((type) => type.sortOrder)).toEqual([1, 2, 3]);
    expect(context.audit).not.toHaveBeenCalled();
  });

  it("lista vacía o llave de más → 400", async () => {
    const context = setup();
    expect((await context.handlers.reorder(req("PUT", { ids: [] }))).status).toBe(400);
    const extra = await context.handlers.reorder(req("PUT", { ids: [1, 2, 3], force: true }));
    expect(extra.status).toBe(400);
    expect(extra.jsonBody).toMatchObject({ error: UNKNOWN_KEYS });
  });
});
