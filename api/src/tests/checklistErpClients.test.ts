import { afterEach, describe, expect, it, vi } from "vitest";
import { findChecklistErpClients, resolveChecklistErpClient, selectChecklistErpClients } from "../lib/checklistErpClients";
import type { CatalogDirectoryInput, CatalogErpCustomer } from "../lib/catalogCustomerDirectory";

const row = (id: string, officialName: string): CatalogErpCustomer => ({
  sourceCustomerId: id, customerId: id, officialName, activeCode: "S", document: null,
});
const source = (sourceId: string, customers: CatalogErpCustomer[]) => ({
  sourceId, label: sourceId, priority: 1, state: "verified" as const, verifiedAt: null, customers,
});
const catalog: CatalogDirectoryInput = {
  allowedSourceIds: new Set(["erp", "stale"]),
  erp: [source("erp", [row("opaque-id-zzz", "Comercial Pólux"), ...Array.from({ length: 24 }, (_, i) => row(`p-${i}`, `Pólux ${i}`))]),
    source("forbidden", [row("forbidden", "Pólux Privado")]),
    { ...source("stale", [row("stale", "Pólux Obsoleto")]), state: "stale" }],
  sag: { state: "unavailable", verifiedAt: null, documents: [], completeScopes: [] },
  sagOnlyCustomers: [{ customerId: "sag-only", name: "Pólux de SAG Admin" }],
};

const contracts = vi.hoisted(() => ({ read: vi.fn(), allowed: vi.fn(), tx: {} }));
vi.mock("../lib/catalogCustomerSnapshotsSqlRepository", () => ({ readSqlCatalogCustomerSnapshots: contracts.read }));
vi.mock("../lib/catalogSourceAccessSqlRepository", () => ({ readAuthorizedCatalogSourceIdsInTransaction: contracts.allowed }));
vi.mock("../lib/sqlTransaction", () => ({ runSqlTransaction: (work: (tx: unknown) => unknown) => work(contracts.tx) }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("Selección de clientes ERP de Checklists", () => {
  it("distingue falta de acceso, permiso de creación y búsqueda sin coincidencias, incluso tras revocar el acceso", async () => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("PORTAL_CATALOG_MATCH_KEY_VERSION", "1");
    vi.stubEnv("PORTAL_CATALOG_CLIENTS_READ_ENABLED", "true");
    const actor = { id: "operator", canCreate: true };
    const transaction = {} as Parameters<typeof resolveChecklistErpClient>[2];
    const denied = { status: 403, error: "erp_source_forbidden" };
    contracts.allowed.mockResolvedValue(catalog.allowedSourceIds);
    contracts.read.mockResolvedValue(catalog);
    await expect(findChecklistErpClients(actor, { q: "pol" })).resolves.toHaveLength(20);
    await expect(findChecklistErpClients(actor, { q: "zzz" })).resolves.toEqual([]);
    contracts.allowed.mockResolvedValue(new Set());
    await expect(findChecklistErpClients(actor, { q: "pol" })).rejects.toMatchObject(denied);
    await expect(resolveChecklistErpClient(actor, "opaque-id-zzz", transaction)).rejects.toMatchObject(denied);
    expect(contracts.allowed).toHaveBeenLastCalledWith(transaction, { actorId: actor.id, environment: "qa" });
    await expect(findChecklistErpClients({ ...actor, canCreate: false }, { q: "pol" })).rejects.toMatchObject({ status: 403, error: "forbidden" });
    await expect(findChecklistErpClients({ ...actor, isSuperAdmin: true }, { q: "pol" })).rejects.toMatchObject({ status: 503, error: "erp_unavailable" });
    expect(contracts.read).toHaveBeenCalledTimes(2);
  });
  it("C1 busca y resuelve por la misma publicación ERP autorizada aunque SAG Admin no esté disponible", async () => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("PORTAL_CATALOG_MATCH_KEY_VERSION", "1");
    vi.stubEnv("PORTAL_CATALOG_CLIENTS_READ_ENABLED", "true");
    vi.stubEnv("PORTAL_CATALOG_DIRECTORY_V2_ENABLED", "true");
    contracts.allowed.mockResolvedValue(catalog.allowedSourceIds);
    contracts.read.mockResolvedValue(catalog);
    const actor = { id: "operator", canCreate: true };
    expect(await findChecklistErpClients(actor, { q: "Pólux" })).toContainEqual({ id: "opaque-id-zzz", name: "Comercial Pólux" });
    const transaction = {} as Parameters<typeof resolveChecklistErpClient>[2];
    await expect(resolveChecklistErpClient(actor, "opaque-id-zzz", transaction)).resolves.toEqual({ id: "opaque-id-zzz", name: "Comercial Pólux" });
    expect(contracts.read.mock.calls).toEqual([[
      { environment: "qa", matchKeyVersion: 1, allowedSourceIds: catalog.allowedSourceIds, erpOnly: true, actorId: actor.id, erpAutocomplete: true }, contracts.tx,
    ], [
      { environment: "qa", matchKeyVersion: 1, allowedSourceIds: catalog.allowedSourceIds, erpOnly: true }, transaction,
    ]]);
    contracts.read.mockResolvedValue({ ...catalog, erp: [] });
    await expect(findChecklistErpClients(actor, { q: "Pólux" })).rejects.toMatchObject({ status: 503, error: "erp_unavailable", details: { reason: "no_verified_publication" } });
    contracts.read.mockRejectedValue(Object.assign(new Error("private driver details"), { code: "ETIMEOUT" }));
    await expect(findChecklistErpClients(actor, { q: "Pólux" })).rejects.toMatchObject({
      status: 503, message: "Se agotó el tiempo de espera al consultar el catálogo ERP. Intente de nuevo.", details: { reason: "timeout" },
    });
  });
  it("CA-02 busca dentro del nombre sin distinguir tildes ni mayúsculas, limita a 20 y devuelve solo id y nombre", () => {
    const results = selectChecklistErpClients(catalog, { search: "pOL" });
    expect(results).toHaveLength(20);
    expect(results).toContainEqual({ id: "opaque-id-zzz", name: "Comercial Pólux" });
    expect(results.every(({ id }) => id === "opaque-id-zzz" || id.startsWith("p-"))).toBe(true);
    expect(results[0]).toEqual({ id: expect.any(String), name: expect.any(String) });
    expect(selectChecklistErpClients(catalog, { search: "zzz" })).toEqual([]);
  });
  it("CA-03 rechaza un ID que no pertenece a un ERP verificado y autorizado", () => {
    for (const clientId of ["missing", "forbidden", "stale", "sag-only"]) {
      expect(selectChecklistErpClients(catalog, { clientId })).toEqual([]);
    }
    expect(selectChecklistErpClients(catalog, { clientId: "opaque-id-zzz" })).toEqual([
      { id: "opaque-id-zzz", name: "Comercial Pólux" },
    ]);
  });
  it("busca después de la fila 100, elige el nombre preferido autorizado y cambia de proyección al renovar la revisión", () => {
    const document = { issuer: "CO", type: "NIT", number: "synthetic" };
    const shared = { ...row("same", "Zeta Pública"), document };
    const reusable = {
      ...catalog, allowedSourceIds: new Set(["a", "b"]),
      preferredSourceByCustomer: new Map([["same", "b"]]),
      erp: [source("a", [...Array.from({ length: 110 }, (_, i) => row(String(i), "Alfa " + i)), shared]),
        source("b", [{ ...shared, officialName: "Zeta Éxito" }]),
        source("private", [{ ...shared, officialName: "Zeta Privada" }])],
    };
    const query = { search: "exi" };
    expect(selectChecklistErpClients(reusable, query)).toEqual([{ id: "same", name: "Zeta Éxito" }]);
    expect(selectChecklistErpClients(reusable, { search: "Zeta" })).toEqual([{ id: "same", name: "Zeta Éxito" }]);
    expect(selectChecklistErpClients({ ...reusable, allowedSourceIds: new Set(["a"]) }, query)).toEqual([]);
    expect(selectChecklistErpClients({ ...reusable, erp: [reusable.erp[0]] }, query)).toEqual([]);
  });
});
