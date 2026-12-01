import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import sql from "mssql";
import { describe, expect, it, vi } from "vitest";
import { readEntry, readEntries, systemsFromRow, type Db, type query } from "../lib/whatsNewSqlRepository";

describe("Qué hay de nuevo batch reads", () => {
  it("prefers normalized membership over a stale mirror and falls back only for legacy rows", () => {
    expect(systemsFromRow({ systems_json: '[{"system_code":"sag_admin"},{"system_code":"sag_web"}]', system_code: "sag_clasico" }))
      .toEqual(["sag_web", "sag_admin"]);
    expect(systemsFromRow({ systems_json: "[]", system_code: "sag_clasico" })).toEqual(["sag_clasico"]);
    expect(systemsFromRow({ systems_json: "[]", system_code: null })).toEqual([]);
  });
  it("reads full normalized history in thirteen requests independent of entry count", async () => {
    const ids = ["a", "b"];
    const execute = vi.fn(async (_db: unknown, statement: string) => statement.startsWith("SELECT e.*") ? ids.map((id, index) => ({
      entry_key: index + 1, source_id: id, entry_number: index + 1, status: "probado", entry_type: "mejora", system_code: "sag_web",
      systems_json: index === 0 ? '[{"system_code":"sag_web"},{"system_code":"sag_admin"}]' : "[]",
      developer_id: "dev", developer_name: "Desarrollo", initial_assignee_name: index === 0 ? "Asesor inicial" : null,
      row_version: Buffer.from("0000000000000001", "hex"),
      what_changed_json: null, client_name_text: null, current_revision_no: 1, current_round_no: 1, last_finding_no: 0, open_findings_count: 0,
      created_at: new Date("2026-11-01Z"), updated_at: new Date("2026-11-01Z"), result_at: new Date("2026-11-01Z"), release_month: "2026-11",
    })) : statement.includes("FROM whats_new.entry_routes r") ? [
      { entry_key: 1, route_no: 1, via_code: "texto", via_text: "Menú principal", level_no: 1, level_kind: "via", label: "Menú principal" },
      { entry_key: 1, route_no: 1, via_code: "texto", via_text: "Menú principal", level_no: 2, level_kind: "submenu", label: "Ventas" },
      { entry_key: 1, route_no: 1, via_code: "texto", via_text: "Menú principal", level_no: 3, level_kind: "opcion", label: "Facturas" },
    ] : statement.includes("FROM whats_new.entry_participants p") ? ids.map((id, index) => ({
      entry_key: index + 1, id: `participant-${id}`, displayName: `Participant ${id}`, role: "asesor", internal_sentinel: "PRIVATE",
    })) : statement.includes("FROM whats_new.round_notes n") ? [
      { entry_key: 1, source_id: "note-a", round_id: "round-a", body_json: '{"type":"doc"}', created_by_id: "a", created_at: new Date("2026-11-01Z") },
      { entry_key: 2, source_id: "note-b", round_id: "round-b", body_json: '{"type":"doc"}', created_by_id: "b", created_at: new Date("2026-11-01Z") },
    ] : statement.includes("FROM whats_new.test_rounds r") && statement.startsWith("SELECT r.*") ? ids.map((id, index) => ({
      entry_key: index + 1, source_id: `round-${id}`, round_no: 1, revision_no: 1, holder_id: id, holder_name: id, status: "probada",
      row_version: Buffer.from("0000000000000001", "hex"), taken_at: new Date("2026-11-01Z"), closed_at: new Date("2026-11-02Z"),
    })) : []);
    const result = await readEntries({} as Db, ids, execute as typeof query);
    expect(result.map((e) => e.id)).toEqual(ids); expect(execute).toHaveBeenCalledTimes(13);
    expect(result.map(e => e.systems)).toEqual([["sag_web", "sag_admin"], ["sag_web"]]);
    expect(result[0].routes).toEqual([{ via: "texto", viaText: "Menú principal", submenus: ["Ventas"], option: "Facturas" }]);
    expect(result.map(({ initialAssigneeName, lastTesterName }) => [initialAssigneeName, lastTesterName]))
      .toEqual([["Asesor inicial", "a"], [null, "b"]]);
    expect(result[0].rounds[0].notes.map((n) => n.id)).toEqual(["note-a"]);
    expect(result[1].rounds[0].notes.map((n) => n.id)).toEqual(["note-b"]);
    expect(result[0].participants).toEqual([{ id: "participant-a", displayName: "Participant a", role: "asesor" }]);
    expect(result[1].participants).toEqual([{ id: "participant-b", displayName: "Participant b", role: "asesor" }]);
    for (const call of execute.mock.calls) {
      expect(call[1]).not.toMatch(/@(?:id|key)\b/);
      expect(call[1]).toContain("OPENJSON(@ids)");
    }
    const singleLoad = vi.fn(async (db: unknown, statement: string) => (await execute(db, statement)).filter((r) => r.entry_key === 1));
    const single = await readEntry({} as Db, "a", false, singleLoad as typeof query);
    expect(single!.detail.participants.every((p) => Object.keys(p).sort().join(",") === "displayName,id,role")).toBe(true);
    expect(single!.state.asesorParticipantIds).toEqual(["participant-a"]);

    const db = { connected: true } as Db;
    const driver = vi.spyOn(sql.Request.prototype, "query").mockImplementation((async (statement: string) => {
      await delay(20);
      const recordsets = await Promise.all(statement.split(";").filter(part => part.trim()).map(part => singleLoad(db, part.trim())));
      return { recordsets, recordset: recordsets[0] };
    }) as unknown as typeof sql.Request.prototype.query);
    try {
      let start = performance.now();
      const sequential = await readEntry(db, "a", true, (async (handle: Db, statement: string) => {
        await delay(20);
        return singleLoad(handle, statement);
      }) as typeof query);
      const sequentialMs = Math.round(performance.now() - start);
      start = performance.now();
      const batched = await readEntry(db, "a", true);
      const batchMs = Math.round(performance.now() - start);
      expect(batched).toEqual(sequential);
      expect(driver).toHaveBeenCalledTimes(2);
      expect(driver.mock.calls[0][0]).toContain("WITH (UPDLOCK,HOLDLOCK)");
      expect(driver.mock.calls[1][0]).toContain("WHERE r.entry_key=@key");
      console.info(`Synthetic SQL latency (20 ms/request), single entry: sequential ${sequentialMs} ms, batched ${batchMs} ms.`);
    } finally { driver.mockRestore(); }
  });
  it("rejects more than 200 entries before any database request", async () => {
    const execute = vi.fn();
    await expect(readEntries({} as Db, Array(201).fill("x"), execute)).rejects.toThrow("Filtre por mes");
    expect(execute).not.toHaveBeenCalled();
  });
});
