import { CatalogDocumentPageChanged, documentPageKey, pageChanged, parseDocumentPage, sameSources } from "./catalogDocumentPage";
import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import {
  CatalogDirectoryError,
  buildCatalogCustomerDirectory,
  getCatalogCustomerDetail,
  type CatalogDirectoryInput,
  type CatalogDirectoryQuery,
} from "./catalogCustomerDirectory";

type Decision = { actorId: string } | { status: 401 | 403 };
export type CatalogDirectoryHttpDependencies = {
  enabled: () => boolean;
  authorize: (request: HttpRequest) => Promise<Decision>;
  readAllowedSourceIds: (actorId: string) => Promise<ReadonlySet<string>>;
  /** Trusted runtime flag only, never a query parameter. SQL rechecks the actor's SAG access. */
  includeSagDirectory?: () => boolean;
  readPublishedDirectory: (allowedSourceIds: ReadonlySet<string>, actorId?: string) => Promise<CatalogDirectoryInput>;
  readRevision?: (actorId: string, allowedSourceIds: ReadonlySet<string>) => Promise<string>;
  readDisplayDocuments?: (input: CatalogDirectoryInput, sourceIds: readonly string[] | undefined, actorId: string) => Promise<CatalogDirectoryInput>;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const states = new Set(["active", "inactive", "unverified", "active_or_unverified", "all"]);
const presences = new Set(["in_web", "not_in_web", "unverified", "all"]);
const params = new Set(["sourceId", "state", "web", "search", "page", "pageSize"]);

function single(query: URLSearchParams, key: string): string | undefined {
  const values = query.getAll(key);
  if (values.length > 1) throw new CatalogDirectoryError("invalid_filter");
  return values[0];
}

function numeric(query: URLSearchParams, key: string, max: number): number | undefined {
  const value = single(query, key);
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(n) || n > max) {
    throw new CatalogDirectoryError("invalid_filter");
  }
  return n;
}

export function parseCatalogDirectoryQuery(query: URLSearchParams): CatalogDirectoryQuery {
  if ([...query.keys()].some(key => !params.has(key))) throw new CatalogDirectoryError("invalid_filter");
  const requested = query.getAll("sourceId");
  if (requested.length > 50 || requested.some(id => !uuid.test(id))) throw new CatalogDirectoryError("invalid_filter");
  const state = single(query, "state");
  const web = single(query, "web");
  const search = single(query, "search");
  if (state !== undefined && !states.has(state) || web !== undefined && !presences.has(web)
    || search !== undefined && (search.length > 120 || /\p{C}/u.test(search))) {
    throw new CatalogDirectoryError("invalid_filter");
  }
  return {
    sourceIds: requested.length ? [...new Set(requested.map(id => id.toLowerCase()))] : undefined,
    state: state as CatalogDirectoryQuery["state"],
    web: web as CatalogDirectoryQuery["web"],
    search,
    page: numeric(query, "page", 2000),
    pageSize: numeric(query, "pageSize", 100),
  };
}

const response = (status: number, jsonBody: unknown): HttpResponseInit => ({
  status,
  headers: { "Cache-Control": "no-store" },
  jsonBody,
});
const notFound = () => response(404, { error: "No encontrado." });
const denied = () => response(403, { error: "No tiene permisos." });

async function readSearchBody(request: HttpRequest): Promise<string> {
  const fail = () => new CatalogDirectoryError("invalid_filter");
  const maxBytes = 2048;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw fail();
  if (!request.body) throw fail();
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) throw fail();
      json += decoder.decode(chunk.value, { stream: true });
    }
    const body: unknown = JSON.parse(json + decoder.decode());
    if (!body || typeof body !== "object" || Object.keys(body).length !== 1 ||
        !("search" in body) || typeof body.search !== "string" ||
        !body.search.trim() || body.search.length > 120 || /\p{C}/u.test(body.search)) throw fail();
    return body.search;
  } catch {
    void reader.cancel().catch(() => {});
    throw fail();
  } finally {
    reader.releaseLock();
  }
}

export function createCatalogDirectoryHttp(deps: CatalogDirectoryHttpDependencies) {
  return async (request: HttpRequest, context: "list" | "detail" | "search"): Promise<HttpResponseInit> => {
    if (!deps.enabled()) return notFound();
    try {
      const auth = await deps.authorize(request);
      if ("status" in auth) {
        return auth.status === 401 ? response(401, { error: "No autenticado." }) : denied();
      }
      const includeSagDirectory = deps.includeSagDirectory?.() === true;
      const params = new URLSearchParams(request.query);
      const mode = parseDocumentPage(params);
      if (mode && (!includeSagDirectory || context === "search" || params.has("search") ||
        (context === "detail" && mode !== "deferred"))) throw new CatalogDirectoryError("invalid_filter");
      const inputQuery = context !== "detail" ? parseCatalogDirectoryQuery(params) : undefined;
      if (context === "search") {
        if (!includeSagDirectory || params.has("search") || !inputQuery) return notFound();
        inputQuery.search = await readSearchBody(request);
      }
      const id = request.params.id;
      if (context === "detail" && (!id || !uuid.test(id))) return notFound();
      const allowed = await deps.readAllowedSourceIds(auth.actorId);
      if (includeSagDirectory && inputQuery) {
        inputQuery.state ??= "active_or_unverified";
        inputQuery.web ??= "in_web";
      }
      if (!allowed.size && !includeSagDirectory) return denied();
      if (inputQuery?.sourceIds?.some(sourceId => !allowed.has(sourceId))) {
        return response(400, { error: "Filtro de catálogo inválido." });
      }
      const loaded = await deps.readPublishedDirectory(allowed, auth.actorId);
      // The authenticated scope overrides repository input even if the reader is miswired.
      const input: CatalogDirectoryInput = { ...loaded, allowedSourceIds: allowed,
        sagOnlyCustomers: includeSagDirectory ? loaded.sagOnlyCustomers : undefined };
      if (mode && inputQuery) {
        const page = buildCatalogCustomerDirectory({ ...input, showDocuments: false }, inputQuery);
        const documentPage = documentPageKey(auth.actorId, allowed, inputQuery, input.revisionStamp, page);
        if (mode === "deferred") {
          return response(200, { ...page, ...(page.items.length && deps.readDisplayDocuments ? { documentPage } : {}) });
        }
        if (mode !== documentPage || !page.items.length || !deps.readDisplayDocuments) throw new CatalogDocumentPageChanged();

        const ids = new Set(page.items.map(item => item.id));
        const selected = new Set(inputQuery.sourceIds ?? allowed);
        const visible: CatalogDirectoryInput = {
          ...input,
          erp: input.erp.filter(source => selected.has(source.sourceId) && source.state === "verified")
            .map(source => ({ ...source, customers: source.customers.filter(row => ids.has(row.customerId)) })),
          sagOnlyCustomers: input.sagOnlyCustomers?.filter(row => ids.has(row.customerId)),
        };
        const resolved = await deps.readDisplayDocuments(visible, inputQuery.sourceIds, auth.actorId);
        const current = await deps.authorize(request);
        if ("status" in current || auth.actorId !== current.actorId) return denied();
        if (!sameSources(allowed, await deps.readAllowedSourceIds(auth.actorId)) ||
          (deps.readRevision && input.revisionStamp !== await deps.readRevision(auth.actorId, allowed))) {
          throw new CatalogDocumentPageChanged();
        }
        const labels = buildCatalogCustomerDirectory(resolved, { state: "all", web: "all", pageSize: 100 });
        const documents = labels.items.flatMap(({ id, displayDocument }) =>
          ids.has(id) && displayDocument ? [{ customerId: id, displayDocument }] : []);
        return response(200, { documentPage, documents });
      }
      const view = !mode && includeSagDirectory && deps.readDisplayDocuments
        ? await deps.readDisplayDocuments(input, inputQuery?.sourceIds, auth.actorId) : input;
      if (context !== "detail") return response(200, buildCatalogCustomerDirectory(view, inputQuery));
      const item = getCatalogCustomerDetail(view, id!.toLowerCase());
      return item ? response(200, item) : notFound();
    } catch (error) {
      if (error instanceof CatalogDocumentPageChanged) return response(409, pageChanged);
      if (error instanceof CatalogDirectoryError && error.code === "invalid_filter") {
        return response(400, { error: "Filtro de catálogo inválido." });
      }
      // No details from drivers or external sources. A fault is not an empty catalog.
      return response(503, { error: "El catálogo de clientes no está disponible." });
    }
  };
}
