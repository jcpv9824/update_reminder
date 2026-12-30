import { HttpRequest } from "@azure/functions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChecklistHandlers } from "../functions/implementationChecklists";
import { ChecklistError } from "../lib/checklistDomain";

const id = "10000000-0000-4000-8000-000000000001";
const actor = { id: "tester", email: "tester@example.invalid", canView: true, canCreate: true, isSuperAdmin: false };
const io = { options: vi.fn(), authenticate: vi.fn(), list: vi.fn(), read: vi.fn(), create: vi.fn(), save: vi.fn(), status: vi.fn(), search: vi.fn() };
const handles = createChecklistHandlers(io);
function request(method: string, body?: unknown, query = "") {
  return new HttpRequest({
    method, url: "https://qa.invalid/api/implementation/checklists" + query, params: { id },
    ...(body === undefined ? {} : { body: { string: JSON.stringify(body) } }),
  });
}
const proposal = { clientId: id, templateId: id };
const write = { rowVersion: "AAAAAAAAAAE=", points: [{ pointId: id, checked: true, notes: null }], evidence: { add: [], remove: [] } };

describe("Checklists API-01 a 08 · frontera HTTP", () => {
  beforeEach(() => {
    for (const fn of Object.values(io)) fn.mockReset();
    io.authenticate.mockResolvedValue(actor);
  });
  it("solo lee plantillas al abrir directamente el formulario y exige permisos de vista y creación", async () => {
    const req = request("GET", undefined, "?view=create-options");
    io.options.mockResolvedValue({ availableTemplates: [] });
    expect(await handles.list(req)).toMatchObject({ status: 200, jsonBody: { availableTemplates: [] } });
    expect(io.list).not.toHaveBeenCalled();
    expect(await handles.list(request("GET", undefined, "?view=create-options&page=1"))).toMatchObject({ status: 400 });
    for (const denied of [{ canView: false }, { canCreate: false }]) {
      io.authenticate.mockResolvedValue({ ...actor, ...denied });
      expect(await handles.list(req)).toMatchObject({ status: 403 });
    }
    expect(io.options).toHaveBeenCalledTimes(1);
  });
  it("CA-10 sin sesión ninguna ruta llega al repositorio", async () => {
    io.authenticate.mockResolvedValue(null);
    for (const handle of Object.values(handles)) expect(await handle(request("POST", write))).toMatchObject({
      status: 401, headers: { "Cache-Control": "private, no-store" },
    });
    const { authenticate: _, ...data } = io;
    for (const fn of Object.values(data)) expect(fn).not.toHaveBeenCalled();
  });
  it("CA-10 conserva 403 de dueño y no acepta autoridad desde el cuerpo", async () => {
    for (const errorSource of [io.save, io.status]) errorSource.mockRejectedValue(new ChecklistError(403, "forbidden", "Sin permiso."));
    const checks = [
      [handles.save, request("PUT", write)], [handles.complete, request("POST", write)],
      [handles.remove, request("DELETE")], [handles.reopen, request("POST")],
    ] as const;
    for (const [handle, req] of checks) expect(await handle(req)).toMatchObject({ status: 403, jsonBody: { error: "forbidden" } });
    expect(await handles.save(request("PUT", { ...write, ownerId: "tester", isSuperAdmin: true }))).toMatchObject({ status: 400 });
    expect(io.save).toHaveBeenCalledTimes(2);
  });
  it("CA-03 rechaza un nombre no seleccionado y distingue permiso de crear de permiso de lectura", async () => {
    expect(await handles.create(request("POST", { client: "Solo texto", templateId: id }))).toMatchObject({ status: 400 });
    expect(io.create).not.toHaveBeenCalled();
    io.authenticate.mockResolvedValue({ ...actor, canView: false });
    expect(await handles.list(request("GET"))).toMatchObject({ status: 403 });
    io.create.mockResolvedValue({ id });
    expect(await handles.create(request("POST", proposal))).toMatchObject({ status: 201, jsonBody: { id } });
    expect(await handles.search(request("GET", undefined, "?q=abc"))).toMatchObject({ status: 200 });
    expect(io.search).toHaveBeenCalledWith(expect.objectContaining({ canView: false }), { q: "abc" });
  });
  it("CA-06 conserva conflicto de combinación y oculta errores internos", async () => {
    const existing = { id, ownerName: "QA", createdAt: "2026-11-26T10:00:00Z", completedAt: null };
    io.create.mockRejectedValueOnce(new ChecklistError(409, "duplicate_in_progress", "Ya está en progreso.", { existing }));
    expect(await handles.create(request("POST", proposal))).toMatchObject({
      status: 409, jsonBody: { error: "duplicate_in_progress", details: { existing } },
    });
    io.create.mockRejectedValueOnce(new Error("PRIVATE_INTERNAL_DETAIL"));
    const result = await handles.create(request("POST", proposal));
    expect(result.status).toBe(500);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_INTERNAL_DETAIL");
  });
  it("A3c rechaza un responsable enviado en create, incluso para superadministrador", async () => {
    io.authenticate.mockResolvedValue({ ...actor, isSuperAdmin: true });
    expect(await handles.create(request("POST", { ...proposal, ownerId: "otro" }))).toMatchObject({ status: 400 });
    expect(io.create).not.toHaveBeenCalled();
  });
  it("A3b distingue Sin ambiente del listado sin filtro", async () => {
    expect(await handles.list(request("GET", undefined, "?environment=none"))).toMatchObject({ status: 200 });
    expect(io.list).toHaveBeenLastCalledWith(actor, { environment: "none", page: 1 });
    expect(await handles.list(request("GET"))).toMatchObject({ status: 200 });
    expect(io.list).toHaveBeenLastCalledWith(actor, { page: 1 });
  });
  it("CA-34 entrega conflicto obsoleto sin reintentar el guardado", async () => {
    io.save.mockRejectedValue(new ChecklistError(409, "stale", "El checklist cambió."));
    expect(await handles.save(request("PUT", write))).toMatchObject({ status: 409, jsonBody: { error: "stale" } });
    expect(io.save).toHaveBeenCalledExactlyOnceWith(actor, id, write, false);
  });
  it("A8 el PUT único finaliza con el mismo control de permisos y no acepta complete de otro tipo", async () => {
    io.save.mockResolvedValue({ id, status: "completed" });
    expect(await handles.save(request("PUT", { ...write, complete: true }))).toMatchObject({ status: 200, jsonBody: { status: "completed" } });
    expect(io.save).toHaveBeenCalledExactlyOnceWith(actor, id, write, true);
    expect(await handles.save(request("PUT", { ...write, complete: "true" }))).toMatchObject({ status: 400 });
    io.authenticate.mockResolvedValue({ ...actor, canView: false });
    expect(await handles.save(request("PUT", { ...write, complete: true }))).toMatchObject({ status: 403 });
    expect(io.save).toHaveBeenCalledTimes(1);
  });
});
