import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ query: vi.fn(), readEntry: vi.fn(), contextFor: vi.fn(), audit: vi.fn(), client: vi.fn(), committed: false, rolledBack: false }));
vi.mock("../lib/sqlTransaction", () => ({ runSqlTransaction: async (fn: (db: object) => Promise<unknown>) => {
  try { const value = await fn({}); f.committed = true; return value; } catch (error) { f.rolledBack = true; throw error; }
} }));
vi.mock("../lib/auditSqlWriter", () => ({ writeSqlAuditLog: f.audit }));
vi.mock("../lib/whatsNewErpClients", () => ({ resolveWhatsNewErpClientName: f.client }));
vi.mock("../lib/whatsNewSqlRepository", async (original) => ({ ...await original<typeof import("../lib/whatsNewSqlRepository")>(), query: f.query, readEntry: f.readEntry, contextFor: f.contextFor }));
import { applyEffects, mutate, requestFingerprint } from "../lib/whatsNewSqlWriteRepository";
import { normalizeRoutes } from "../lib/whatsNewRoutes";
import type sql from "mssql";
import { PERMISSIONS } from "../lib/whatsNewModel";
import { context, entry } from "./whatsNewCommands.test";

describe("Qué hay de nuevo transactional write boundary", () => {
  beforeEach(() => { f.query.mockReset(); f.readEntry.mockReset(); f.contextFor.mockReset(); f.audit.mockReset(); f.client.mockReset(); f.committed = false; f.rolledBack = false; });
  it("replaces system membership and its scalar mirror in the same write transaction", async () => {
    const ctx = context(), state = { ...entry(), status: "borrador" as const, developerId: context().actor.id };
    f.query.mockResolvedValue([]); f.contextFor.mockResolvedValue(ctx); f.readEntry.mockResolvedValue({ state, detail: {} });
    await mutate({ actor: ctx.actor, operation: "draft", id: state.id, body: { systems: ["sag_admin", "sag_web"] }, etag: state.etag, idempotencyKey: null });
    const calls = f.query.mock.calls;
    expect(calls.some(([, statement]) => statement.includes("UPDATE whats_new.entries SET system_code=@p0"))).toBe(true);
    expect(calls.filter(([, statement]) => statement.startsWith("INSERT whats_new.entry_systems")).map(c => c[2].system)).toEqual(["sag_web", "sag_admin"]);
    expect(new Set(calls.map(c => c[0])).size).toBe(1); expect(f.committed).toBe(true);
  });
  it("stores the free via independently and snapshots it without rewriting old revisions", async () => {
    f.query.mockResolvedValue([{ routeKey: 7 }]);
    await applyEffects({} as sql.Transaction, 1, context().actor, context().now, [{ kind: "routes.replace", routes: normalizeRoutes([
      { via: "texto", viaText: "Menú principal", submenus: ["Ventas"], option: "Facturas" },
    ], "publish") }]);
    const insert = f.query.mock.calls.find(([, statement]) => statement.startsWith("INSERT whats_new.entry_routes"));
    expect(insert?.[1]).toContain("via_text"); expect(insert?.[2]).toMatchObject({ via: "texto", viaText: "Menú principal" });
    const levels = f.query.mock.calls.filter(([, statement]) => statement.startsWith("INSERT whats_new.entry_route_levels"));
    expect(levels[0][2]).toMatchObject({ kind: "via", label: "Menú principal" });
    expect(f.query.mock.calls.every(([, statement]) => !/UPDATE whats_new.entry_revisions|DELETE FROM whats_new.entry_revisions/.test(statement))).toBe(true);
  });
  it("rolls back the whole draft when system insertion fails, rather than saving a partial mirror", async () => {
    const ctx = context(), state = { ...entry(), status: "borrador" as const, developerId: context().actor.id };
    f.query.mockImplementation(async (_db, statement) => {
      if (statement.startsWith("INSERT whats_new.entry_systems")) throw new Error("simulated write failure");
      return [];
    });
    f.contextFor.mockResolvedValue(ctx); f.readEntry.mockResolvedValue({ state, detail: {} });
    await expect(mutate({ actor: ctx.actor, operation: "draft", id: state.id, body: { systems: ["sag_admin"] }, etag: state.etag, idempotencyKey: null }))
      .rejects.toThrow("simulated write failure");
    expect(f.rolledBack).toBe(true); expect(f.committed).toBe(false); expect(f.audit).not.toHaveBeenCalled();
  });
  function prepareWithdrawal() {
    const ctx = context();
    ctx.actor.areas = new Set(["soporte"]);
    ctx.actor.permissions = new Set([PERMISSIONS.view, PERMISSIONS.test]);
    const state = { ...entry(), status: "en_pruebas" as const, openRound: { id: "open-round", roundNo: 4, revisionNo: 1, holderId: ctx.actor.id, checklist: [] } };
    f.query.mockResolvedValue([]);
    f.contextFor.mockResolvedValue(ctx);
    f.readEntry.mockResolvedValueOnce({ state, detail: { id: state.id, etag: state.etag, rounds: [] } })
      .mockResolvedValueOnce({ state: { ...state, status: "eliminada", openRound: null }, detail: { id: state.id, etag: '"withdrew"', status: "eliminada" } });
    return { ctx, state, args: { actor: ctx.actor, operation: "delete" as const, id: state.id, body: {}, etag: state.etag, idempotencyKey: null } };
  }
  it("withdraws under the parent lock and writes only the tombstone, round closure and history", async () => {
    const { args, state } = prepareWithdrawal();
    await expect(mutate(args)).resolves.toMatchObject({ detail: { status: "eliminada" } });
    expect(f.readEntry.mock.calls[0].slice(1)).toEqual([state.id, true]);
    const writes = f.query.mock.calls.map((call) => call[1] as string);
    expect(writes).toEqual([
      expect.stringContaining("UPDATE whats_new.entries SET status=@p0,deleted_at=@p1"),
      expect.stringContaining("UPDATE whats_new.test_rounds SET status=@status"),
      expect.stringContaining("INSERT whats_new.entry_log"),
    ]);
    expect(f.audit).toHaveBeenCalledOnce();
    expect(f.audit).toHaveBeenCalledWith(f.readEntry.mock.calls[0][0], expect.objectContaining({ action: "whats_new_entry_deleted" }));
    expect(f.committed).toBe(true);
  });
  it("rejects a stale entry version without touching its history or open round", async () => {
    const { args } = prepareWithdrawal();
    await expect(mutate({ ...args, etag: '"stale-second-tab"' }))
      .rejects.toMatchObject({ status: 409, code: "version_desactualizada" });
    expect(f.query).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
    expect(f.rolledBack).toBe(true);
  });
  it("does not disclose or mutate another developer's draft to assigned Support", async () => {
    const { args, state } = prepareWithdrawal();
    f.readEntry.mockReset().mockResolvedValueOnce({
      state: { ...state, status: "borrador", openRound: null, initialTesterId: args.actor.id },
      detail: { id: state.id, etag: state.etag },
    });
    await expect(mutate(args)).rejects.toMatchObject({ status: 404 });
    expect(f.query).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });
  it("writes the canonical ERP name inside the draft transaction and never an input label", async () => {
    const ctx = context();
    const state = { ...entry(), type: "nuevo" as const, status: "borrador" as const, developerId: ctx.actor.id };
    const id = "abcdef12-1111-2222-3333-444444444444";
    f.query.mockResolvedValue([]);
    f.readEntry.mockResolvedValue({ state, detail: { rounds: [] } });
    f.contextFor.mockResolvedValue(ctx);
    f.client.mockResolvedValue("Cliente ERP canónico");
    await mutate({ actor: ctx.actor, operation: "draft", id: state.id, body: { clientId: id }, etag: state.etag, idempotencyKey: null });
    const update = f.query.mock.calls.find((call) => (call[1] as string).startsWith("UPDATE whats_new.entries SET client_name_text="));
    expect(update?.[2]).toMatchObject({ p0: "Cliente ERP canónico" });
    expect(f.client.mock.calls[0][2]).toBe(update?.[0]);
    expect(f.committed).toBe(true);
  });
  it("does not insert a draft when the selected ERP identity is rejected", async () => {
    const ctx = context();
    const error = new Error("Selección no permitida");
    f.query.mockResolvedValue([]);
    f.client.mockRejectedValue(error);
    await expect(mutate({
      actor: ctx.actor, operation: "create", id: null,
      body: { type: "nuevo", clientId: "abcdef12-1111-2222-3333-444444444444" }, etag: null, idempotencyKey: "same-key-123",
    })).rejects.toBe(error);
    expect(f.query.mock.calls.some((call) => (call[1] as string).startsWith("INSERT whats_new.entries"))).toBe(false);
    expect(f.rolledBack).toBe(true);
  });
  it("projects participants from older idempotency snapshots without internal SQL keys", async () => {
    const snapshot = { id: "original", participants: [{ id: "tester", displayName: "Prueba", role: "asesor", entry_key: 17, private_sentinel: "PRIVATE" }] };
    f.query.mockResolvedValueOnce([{ request_sha256: requestFingerprint("take", "entry", {}), response_json: JSON.stringify(snapshot) }])
      .mockResolvedValueOnce([{ status: "en_pruebas", developerId: "author" }]);
    const result = await mutate({ actor: context().actor, operation: "take", id: "entry", body: {}, etag: '"stale"', idempotencyKey: "same-key-123" });
    expect(result.detail.participants).toEqual([{ id: "tester", displayName: "Prueba", role: "asesor" }]);
    expect(f.readEntry).not.toHaveBeenCalled(); expect(f.query).toHaveBeenCalledTimes(2);
  });
  const mention = { type: "doc", content: [{ type: "paragraph", content: [{ type: "mencion", attrs: { id: "mentioned", etiqueta: "Etiqueta recibida" } }] }] };
  function prepareNoteDraft() {
    const ctx = context(); const state = { ...entry(), status: "en_pruebas" as const,
      openRound: { id: "round", roundNo: 1, revisionNo: 1, holderId: ctx.actor.id, checklist: [] } };
    f.query.mockResolvedValue([{ source_id: state.id }]);
    f.readEntry.mockResolvedValue({ state, detail: { rounds: [{ id: "round", etag: state.etag }] } });
    f.contextFor.mockResolvedValue(ctx);
    return { ctx, args: { actor: ctx.actor, operation: "note-draft" as const, id: "round", body: { body: mention as unknown }, etag: state.etag, idempotencyKey: null } };
  }
  it("rejects an unknown mention before saving a note draft", async () => {
    const { args } = prepareNoteDraft();
    await expect(mutate(args)).rejects.toMatchObject({ status: 400, code: "texto_enriquecido_invalido" });
    expect(f.contextFor.mock.calls[0][4]).toContain("mentioned");
    expect(f.query.mock.calls.some((c) => c[1].startsWith("UPDATE"))).toBe(false);
    expect(f.rolledBack).toBe(true); expect(f.committed).toBe(false); expect(f.audit).not.toHaveBeenCalled();
  });
  it("saves a note draft mention with its current canonical directory label", async () => {
    const { ctx, args } = prepareNoteDraft();
    ctx.users.set("mentioned", { id: "mentioned", displayName: "Nombre vigente", email: "user@example.invalid", active: true, areas: [] });
    await mutate(args);
    const write = f.query.mock.calls.find((c) => c[1].startsWith("UPDATE whats_new.test_rounds SET note_draft_json"));
    expect(JSON.parse(write![2].body)).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "mencion", attrs: { id: "mentioned", etiqueta: "Nombre vigente" } }] }] });
    expect(mention.content[0].content[0].attrs.etiqueta).toBe("Etiqueta recibida");
    expect(f.committed).toBe(true); expect(f.audit).not.toHaveBeenCalled();
  });
  it.each([null, { type: "doc", content: [] }])("preserves empty note-draft clearing/autosave %j", async (body) => {
    const { args } = prepareNoteDraft(); args.body.body = body;
    await mutate(args);
    const write = f.query.mock.calls.find((c) => c[1].startsWith("UPDATE whats_new.test_rounds SET note_draft_json"));
    expect(JSON.parse(write![2].body)).toEqual(body === null ? null : { type: "doc" }); expect(f.committed).toBe(true);
  });
  it("keeps note-draft files unavailable without any write", async () => {
    const { args } = prepareNoteDraft();
    args.body.body = { type: "doc", content: [{ type: "image", attrs: { fileId: "11111111-1111-4111-8111-111111111111" } }] };
    await expect(mutate(args)).rejects.toMatchObject({ status: 503, code: "almacenamiento_no_disponible" });
    expect(f.query.mock.calls.some((c) => c[1].startsWith("UPDATE"))).toBe(false); expect(f.rolledBack).toBe(true);
  });
  it("replays the original snapshot before checking the stale ETag", async () => {
    const snapshot = { id: "original", etag: '"original"' };
    f.query.mockResolvedValueOnce([{ request_sha256: requestFingerprint("take", "entry", {}), response_json: JSON.stringify(snapshot) }])
      .mockResolvedValueOnce([{ status: "en_pruebas", developerId: "author" }]);
    const result = await mutate({ actor: context().actor, operation: "take", id: "entry", body: {}, etag: '"stale"', idempotencyKey: "same-key-123" });
    expect(result).toEqual({ detail: snapshot, replayed: true }); expect(f.readEntry).not.toHaveBeenCalled(); expect(f.audit).not.toHaveBeenCalled();
    expect(f.query).toHaveBeenCalledTimes(2);
  });
  it("does not replay an internal snapshot once the resource is no longer visible", async () => {
    const snapshot = { id: "entry", etag: '"original"' };
    const actor = { ...context().actor, permissions: new Set([PERMISSIONS.view, PERMISSIONS.test]) };
    f.query.mockResolvedValueOnce([{ request_sha256: requestFingerprint("take", "entry", {}), response_json: JSON.stringify(snapshot) }])
      .mockResolvedValueOnce([{ status: "eliminada", developerId: "author" }]);
    await expect(mutate({ actor, operation: "take", id: "entry", body: {}, etag: '"stale"', idempotencyKey: "same-key-123" }))
      .rejects.toMatchObject({ status: 404, code: "no_encontrado" });
    expect(f.readEntry).not.toHaveBeenCalled(); expect(f.audit).not.toHaveBeenCalled();
  });
  it("rejects key reuse with a different payload and rolls back", async () => {
    f.query.mockResolvedValue([{ request_sha256: requestFingerprint("create", null, { type: "mejora" }), response_json: "{}" }]);
    await expect(mutate({ actor: context().actor, operation: "create", id: null, body: { type: "nuevo" }, etag: null, idempotencyKey: "same-key-123" })).rejects.toMatchObject({ status: 409, code: "llave_idempotencia_reutilizada" });
    expect(f.rolledBack).toBe(true); expect(f.audit).not.toHaveBeenCalled();
  });
  it("does not replay an authorized snapshot after the actor loses their current area", async () => {
    const actor = context().actor; actor.areas = new Set(["desarrollo"]);
    await expect(mutate({ actor, operation: "take", id: "entry", body: {}, etag: '"stale"', idempotencyKey: "same-key-123" })).rejects.toMatchObject({ status: 403, code: "area_requerida" });
    expect(f.query).not.toHaveBeenCalled();
  });
  it("rejects a stale write before applying effects", async () => {
    f.query.mockResolvedValue([]); f.readEntry.mockResolvedValue({ state: entry(), detail: { rounds: [] } }); f.contextFor.mockResolvedValue(context());
    await expect(mutate({ actor: context().actor, operation: "take", id: "entry", body: {}, etag: '"stale"', idempotencyKey: "same-key-123" })).rejects.toMatchObject({ status: 409, code: "version_desactualizada" });
    expect(f.query.mock.calls.some((c) => c[1].startsWith("UPDATE whats_new.entries"))).toBe(false); expect(f.rolledBack).toBe(true);
  });
  it.each(["draft", "client-text", "checklist", "note-draft", "round-progress"] as const)("%s PUT/PATCH requires ETag, not an idempotency key", async (operation) => {
    f.query.mockResolvedValue([{ source_id: "entry" }]);
    f.readEntry.mockResolvedValue({ state: entry(), detail: { rounds: [{ id: "resource", etag: '"current"' }] } });
    f.contextFor.mockResolvedValue(context());
    await expect(mutate({ actor: context().actor, operation, id: "resource", body: {}, etag: '"stale"', idempotencyKey: null }))
      .rejects.toMatchObject({ status: 409, code: "version_desactualizada" });
    expect(f.query.mock.calls.some((c) => c[1].includes("whats_new.idempotency_keys"))).toBe(false);
  });
  it("writes round progress atomically under the current round ETag", async () => {
    const { ctx, args } = prepareNoteDraft();
    const roundEtag = '"round-current"';
    const state = { ...entry(), status: "en_pruebas" as const,
      openRound: { id: "round", roundNo: 1, revisionNo: 1, holderId: ctx.actor.id, checklist: [{ itemNo: 1, label: "Probar", checked: false }] } };
    f.query.mockResolvedValue([{ source_id: state.id }]);
    f.readEntry.mockResolvedValue({ state, detail: { rounds: [{ id: "round", etag: roundEtag }] } });
    const body = { items: [{ itemNo: 1, checked: true }], body: null };
    await expect(mutate({ ...args, operation: "round-progress", body })).rejects.toMatchObject({ code: "version_desactualizada" });
    expect(f.query.mock.calls.every(c => !c[1].includes("UPDATE"))).toBe(true);
    f.query.mockClear();
    await mutate({ ...args, operation: "round-progress", body, etag: roundEtag });
    const writes = f.query.mock.calls.filter(c => c[1].includes("UPDATE"));
    expect(writes.map(c => c[1]).join("\n")).toMatch(/UPDATE c SET checked=@checked[\s\S]+UPDATE whats_new.test_rounds SET note_draft_json/);
    expect(new Set(writes.map(c => c[0])).size).toBe(1);
    expect(f.committed).toBe(true);
  });
  it("requires publication permission even before replaying an approved entry", async () => {
    const ctx = context();
    ctx.actor.permissions = new Set([PERMISSIONS.view, PERMISSIONS.test]);
    await expect(mutate({ actor: ctx.actor, operation: "mark-tested", id: entry().id,
      body: { publishToClients: true }, etag: entry().etag, idempotencyKey: "approved-replay-key" }))
      .rejects.toMatchObject({ status: 403, code: "sin_permiso" });
    expect(f.query).not.toHaveBeenCalled();
  });
  it("state effects, round, participants and audit have one transaction owner; audit failure rolls back", async () => {
    const state = entry();
    f.query.mockImplementation(async (_db, statement) => statement.includes("OUTPUT inserted.round_key") ? [{ roundKey: 1 }] : []);
    f.readEntry.mockResolvedValue({ state, detail: { rounds: [] } }); f.contextFor.mockResolvedValue(context()); f.audit.mockRejectedValue(new Error("audit failure"));
    await expect(mutate({ actor: context().actor, operation: "take", id: state.id, body: {}, etag: state.etag, idempotencyKey: "same-key-123" })).rejects.toThrow("audit failure");
    expect(f.rolledBack).toBe(true); expect(f.committed).toBe(false);
    const statements = f.query.mock.calls.map((c) => c[1] as string);
    expect(statements.some((s) => s.includes("INSERT whats_new.test_rounds"))).toBe(true);
    expect(statements.some((s) => s.includes("INSERT whats_new.entry_participants"))).toBe(true);
    expect(new Set(f.query.mock.calls.map((c) => c[0])).size).toBe(1);
  });
});
