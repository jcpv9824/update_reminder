import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBiDashboardTypeSqlStore } from "../lib/biDashboardTypesSqlRepository";

const mocks = vi.hoisted(() => ({
  db: { name: "transaction" },
  queries: vi.fn(),
}));

vi.mock("mssql", async (original) => {
  const { default: sql } = await original<typeof import("mssql")>();
  return {
    default: {
      ...sql,
      Request: class {
        params: Record<string, unknown> = {};
        constructor(private readonly db: unknown) {}
        input(name: string, _type: unknown, value: unknown) { this.params[name] = value; }
        query(statement: string) { return mocks.queries(this.db, statement, this.params); }
      },
    },
  };
});

const selected = [
  { id: 7, rowVersion: "AAAAAAAAB9E=" },
  { id: 8, rowVersion: "AAAAAAAAB9I=" },
];

function setup() {
  const getDb = vi.fn(async () => { throw new Error("unexpected connection outside transaction"); });
  const transaction = vi.fn(async (work) => work(mocks.db));
  const store = createBiDashboardTypeSqlStore({ getDb, transaction });
  return { getDb, store, transaction };
}

describe("BI: reserva SQL de los tipos antes de aplicar", () => {
  beforeEach(() => mocks.queries.mockReset());

  it("valida los bytes exactos de rowversion y escribe todos con un solo cierre de transacción", async () => {
    const { getDb, store, transaction } = setup();
    mocks.queries.mockResolvedValueOnce({ recordset: [{ id: 7 }, { id: 8 }] }).mockResolvedValueOnce({ recordset: [] });
    await store.reserveForApply(selected);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(getDb).not.toHaveBeenCalled();
    expect(mocks.queries).toHaveBeenCalledTimes(2);
    expect(mocks.queries.mock.calls[0]).toEqual([
      mocks.db, expect.stringMatching(/UPDLOCK,HOLDLOCK[\s\S]+t\.active=1 AND t\.row_version=CONVERT\(binary\(8\),j\.versionHex,2\)/),
      { versions: JSON.stringify([{ id: 7, versionHex: "00000000000007d1" }, { id: 8, versionHex: "00000000000007d2" }]) },
    ]);
    expect(mocks.queries.mock.calls[1]).toEqual([
      mocks.db, expect.stringMatching(/SET first_used_at=SYSUTCDATETIME\(\)[\s\S]+WHERE t\.first_used_at IS NULL/),
      { ids: "[7,8]" },
    ]);
  });

  it("no escribe si falta un tipo activo con la versión solicitada", async () => {
    const { store, transaction } = setup();
    mocks.queries.mockResolvedValueOnce({ recordset: [{ id: 7 }] });
    await expect(store.reserveForApply(selected)).rejects.toMatchObject({
      status: 409, details: { stage: "validation", unavailableTypeIds: [8] },
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(mocks.queries).toHaveBeenCalledTimes(1);
  });
});
