import { CatalogDocumentPageChanged, documentPageKey, pageChanged, parseDocumentPage, sameSources } from "./catalogDocumentPage";
import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import { CatalogDirectoryError, type CatalogDirectoryQuery } from "./catalogCustomerDirectory";
import { parseCatalogDirectoryQuery } from "./catalogDirectoryHttp";
import { catalogLicenseDisplayNames } from "./catalogLicenseDisplayNames";
import type { CatalogMasterView } from "./catalogMasterInventoryHttp";

export type CatalogObservedInventoryV2Tab = "available" | "customers" | "licenseCustomers";
export type CatalogObservedInventoryV2Query = Readonly<CatalogDirectoryQuery & {
  view: CatalogMasterView;
  actorId: string;
  allowedSourceIds: ReadonlySet<string>;
  page: number;
  pageSize: number;
  environmentFilter?: "production" | "test" | "demo" | "unknown";
  tab?: CatalogObservedInventoryV2Tab;
  code?: string;
}>;

export type CatalogObservedInventoryV2Item = Readonly<{
  id: string;
  customerId?: string;
  customerName?: string;
  name?: string;
  environment?: "production" | "test" | "demo" | "unknown";
  detail?: string;
  code?: string;
  licenses?: readonly string[];
}>;
export type CatalogObservedInventoryV2Result = Readonly<{
  revisionStamp?: string;
  state: "verified" | "partial" | "unavailable";
  total: number;
  items: readonly CatalogObservedInventoryV2Item[];
  sources?: readonly Readonly<{ id: string; label: string }>[];
}>;

type Access = { actorId: string; canReadCustomerDocuments?: boolean } | { status: 401 | 403 };
const invalid = (): never => { throw new CatalogDirectoryError("invalid_filter"); };
const envs = new Set(["production", "test", "demo", "unknown"]);
const tabs = new Set(["available", "customers", "licenseCustomers"]);
const respond = (status: number, jsonBody: unknown): HttpResponseInit =>
  ({ status, jsonBody, headers: { "Cache-Control": "no-store" } });

function parse(query: URLSearchParams, view: CatalogMasterView) {
  const check = new URLSearchParams(query);
  function take(key: string) {
    const found = check.getAll(key);
    if (found.length > 1) return invalid();
    check.delete(key);
    return found[0];
  }
  if (take("v") !== "2") return invalid();
  const environment = take("environment"), rawTab = take("tab"), code = take("code");
  const tab = view === "licenses" ? rawTab ?? "available" : undefined;
  if (view === "licenses") {
    if (environment !== undefined || !tabs.has(tab!) ||
      (tab === "licenseCustomers" ? !code || !Object.hasOwn(catalogLicenseDisplayNames, code) : code !== undefined)) return invalid();
    if (tab === "available" && [...check.keys()].some(key => !["page", "pageSize"].includes(key))) return invalid();
  } else if (rawTab !== undefined || code !== undefined ||
    (environment !== undefined && !envs.has(environment)) ||
    [...check.keys()].some(key => !["page", "pageSize", "search"].includes(key))) return invalid();
  const filters = parseCatalogDirectoryQuery(check);
  const search = filters.search?.trim();
  return { ...filters, search, page: filters.page ?? 1, pageSize: filters.pageSize ?? 25,
    environmentFilter: environment as CatalogObservedInventoryV2Query["environmentFilter"],
    tab: tab as CatalogObservedInventoryV2Tab | undefined, code };
}

export function createCatalogObservedInventoryV2Http(deps: {
  authorize(request: HttpRequest, view: CatalogMasterView): Promise<Access>;
  readSources(actorId: string): Promise<ReadonlySet<string>>;
  read(args: CatalogObservedInventoryV2Query): Promise<CatalogObservedInventoryV2Result>;
  readRevision?(actorId: string, allowedSourceIds: ReadonlySet<string>): Promise<string>;
  readDocuments?(args: CatalogObservedInventoryV2Query, customerIds: readonly string[], revisionStamp?: string): Promise<ReadonlyMap<string, string>>;
}) {
  return async (request: HttpRequest, view: CatalogMasterView): Promise<HttpResponseInit> => {
    try {
      const auth = await deps.authorize(request, view);
      if ("status" in auth) return respond(auth.status, { error: auth.status === 401 ? "No autenticado." : "No tiene permisos." });
      const params = new URLSearchParams(request.query);
      const mode = parseDocumentPage(params);
      const filters = parse(params, view);
      const allowedSourceIds = await deps.readSources(auth.actorId);
      if (filters.sourceIds?.some(id => !allowedSourceIds.has(id))) return invalid();
      const args = { ...filters, view, actorId: auth.actorId, allowedSourceIds };
      if (mode && mode !== "deferred" && !auth.canReadCustomerDocuments) return respond(403, { error: "No tiene permisos." });
      const result = await deps.read(args);
      const customers = view === "licenses" && filters.tab === "available" ? [] :
        [...new Set(result.items.flatMap(row => row.customerId ? [row.customerId] : []))];
      let documents: ReadonlyMap<string, string> | undefined;
      const canEnrich = auth.canReadCustomerDocuments === true && customers.length > 0 && !!deps.readDocuments;
      if (!mode && canEnrich && deps.readDocuments) {
        // Document enrichment fails closed without discarding the authorized inventory rows.
        try { documents = await deps.readDocuments(args, customers); } catch { /* no source or driver details */ }
      }
      // Explicit projection: trust only the independently verified document map, not the inventory row.
      const items = result.items.map(row => view !== "licenses"
        ? { id: row.id, customerId: row.customerId, customerName: row.customerName,
          displayDocument: row.customerId ? documents?.get(row.customerId) ?? null : null,
          name: row.name, environment: row.environment, ...(row.detail ? { detail: row.detail } : {}) }
        : filters.tab === "available" ? { id: row.id, code: row.code, name: row.name }
        : { id: row.id, customerId: row.customerId, customerName: row.customerName,
          displayDocument: row.customerId ? documents?.get(row.customerId) ?? null : null,
          ...(filters.tab === "customers" ? { licenses: row.licenses } : {}) });
      const page = { items, total: result.total, state: result.state, page: filters.page, pageSize: filters.pageSize,
        ...(result.sources ? { sources: result.sources.map(({ id, label }) => ({ id, label })) } : {}) };
      if (!mode || (mode === "deferred" && !canEnrich)) return respond(200, page);
      const documentPage = documentPageKey(auth.actorId, allowedSourceIds, { view, ...filters }, result.revisionStamp, page);
      if (mode === "deferred") return respond(200, { ...page, documentPage });
      if (mode !== documentPage || !canEnrich || !deps.readDocuments) throw new CatalogDocumentPageChanged();

      const resolved = await deps.readDocuments(args, customers, result.revisionStamp);
      const current = await deps.authorize(request, view);
      if ("status" in current || auth.actorId !== current.actorId || !current.canReadCustomerDocuments) {
        return respond(403, { error: "No tiene permisos." });
      }
      if (!sameSources(allowedSourceIds, await deps.readSources(auth.actorId)) ||
        (deps.readRevision && result.revisionStamp !== await deps.readRevision(auth.actorId, allowedSourceIds))) {
        throw new CatalogDocumentPageChanged();
      }
      return respond(200, { documentPage, documents: customers.flatMap(customerId => {
        const displayDocument = resolved.get(customerId);
        return displayDocument ? [{ customerId, displayDocument }] : [];
      }) });
    } catch (error) {
      if (error instanceof CatalogDocumentPageChanged) return respond(409, pageChanged);
      if (error instanceof CatalogDirectoryError && error.code === "invalid_filter") {
        return respond(400, { error: "Consulta de inventario inválida." });
      }
      return respond(503, { error: "No se pudo consultar el inventario del catálogo." });
    }
  };
}
