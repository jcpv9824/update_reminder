import { app } from "@azure/functions";
import { requireUser, loadUserProfile } from "../lib/auth";
import { readCatalogDisplayRevision } from "../lib/catalogDisplayRevisionSqlRepository";
import { createCatalogDirectoryHttp } from "../lib/catalogDirectoryHttp";
import { readAuthorizedCatalogSourceIds } from "../lib/catalogSourceAccessSqlRepository";
import { readSqlCatalogCustomerSnapshots } from "../lib/catalogCustomerSnapshotsSqlRepository";
import { addCatalogCustomerDocuments } from "../lib/catalogCustomerDocumentDisplay";
import { createCatalogCustomerInventoryHttp } from "../lib/catalogCustomerInventoryHttp";
import { readSqlCatalogSagCustomerEvidence } from "../lib/catalogSagCustomerEvidenceSqlRepository";
import { createCatalogMasterInventoryHttp, type CatalogMasterView } from "../lib/catalogMasterInventoryHttp";
import { readSqlCatalogMasterInventory, readSqlCatalogObservedInventory } from "../lib/catalogMasterInventorySqlRepository";
import { createCatalogObservedInventoryV2Http } from "../lib/catalogObservedInventoryV2Http";
import { readSqlCatalogObservedInventoryV2 } from "../lib/catalogObservedInventoryV2SqlRepository";
import { readCatalogObservedInventoryDocuments } from "../lib/catalogObservedInventoryDocuments";
import type { HttpRequest } from "@azure/functions";
import { canViewClients, canViewDatabases, canViewDomains, canViewLicensingOption } from "../lib/managementAccess";
import { loadRoleDefinitions } from "../lib/roleDefinitionStore";
import type { CatalogEnvironment } from "../lib/catalogSourceConfiguration";
import { catalogClientsReadEnabled, catalogFullReadEnabled, catalogObservedInventoryEnabled, catalogDirectoryV2Enabled } from "../lib/catalogReadScope";

function environment(): CatalogEnvironment {
  const configured = process.env.PORTAL_SAG_ENVIRONMENT?.trim();
  if (configured === "qa" || configured === "production") return configured;
  throw new Error("Catalog environment not provided.");
}

function matchKeyVersion(): number {
  const raw = process.env.PORTAL_CATALOG_MATCH_KEY_VERSION ?? "";
  const value = Number(raw);
  if (!/^[1-9][0-9]{0,4}$/.test(raw) || !Number.isSafeInteger(value) || value > 32767) {
    throw new Error("Catalog match key version not provided.");
  }
  return value;
}

const readRevision = (actorId: string, allowedSourceIds: ReadonlySet<string>) =>
  readCatalogDisplayRevision({ actorId, allowedSourceIds, environment: environment(), matchKeyVersion: matchKeyVersion() });

const directory = createCatalogDirectoryHttp({
  readRevision,
  enabled: catalogClientsReadEnabled,
  includeSagDirectory: catalogDirectoryV2Enabled,
  authorize: async request => {
    try {
      const actor = await loadUserProfile(await requireUser(request));
      if (!actor || !canViewClients(actor, await loadRoleDefinitions())) return { status: 403 };
      return { actorId: actor.id };
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (status === 401 || status === 403) return { status };
      throw error;
    }
  },
  readAllowedSourceIds: actorId => readAuthorizedCatalogSourceIds({ actorId, environment: environment() }),
  readDisplayDocuments: (input, sourceIds, actorId) =>
    addCatalogCustomerDocuments(input, environment(), matchKeyVersion(), sourceIds, undefined, actorId),
  readPublishedDirectory: (allowedSourceIds, actorId) => readSqlCatalogCustomerSnapshots({
    allowedSourceIds,
    ...(catalogDirectoryV2Enabled() ? { actorId, includeSagDirectory: true, displayOnly: true } : {}),
    environment: environment(),
    matchKeyVersion: matchKeyVersion(),
  }),
});

app.http("catalogCustomersList", {
  route: "catalog/customers",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: request => directory(request, "list"),
});

app.http("catalogCustomersSearch", {
  route: "catalog/customers/search",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: request => directory(request, "search"),
});

app.http("catalogCustomerDetail", {
  route: "catalog/customers/{id}",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: request => directory(request, "detail"),
});

const inventory = createCatalogCustomerInventoryHttp({
  enabled: () => process.env.PORTAL_CATALOG_READ_ENABLED?.trim() === "true",
  authorize: async (request, view) => {
    try {
      const actor = await loadUserProfile(await requireUser(request));
      if (!actor) return { status: 403 };
      const roles = (await loadRoleDefinitions()).filter(role => role.active !== false);
      if (!canViewClients(actor, roles) || (view === "domains" ? !canViewDomains(actor, roles)
        : !canViewLicensingOption(actor, roles))) return { status: 403 };
      return { actorId: actor.id };
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (status === 401 || status === 403) return { status };
      throw error;
    }
  },
  readAllowedSourceIds: actorId => readAuthorizedCatalogSourceIds({ actorId, environment: environment() }),
  readEvidence: (customerId, allowedSourceIds) => readSqlCatalogSagCustomerEvidence({
    customerId, allowedSourceIds, environment: environment(), matchKeyVersion: matchKeyVersion(),
  }),
});

for (const view of ["domains", "licenses"] as const) {
  app.http(`catalogCustomerInventory_${view}`, {
    route: `catalog/customers/{id}/${view}`, methods: ["GET"], authLevel: "anonymous",
    handler: request => inventory(request, view),
  });
}

async function authorizeInventory(request: HttpRequest, view: CatalogMasterView):
  Promise<{ actorId: string; canReadCustomerDocuments: boolean } | { status: 401 | 403 }> {
    try {
      const actor = await loadUserProfile(await requireUser(request));
      if (!actor) return { status: 403 as const };
      const roles = (await loadRoleDefinitions()).filter(role => role.active !== false);
      const permission = view === "domains" ? canViewDomains : view === "databases" ? canViewDatabases : canViewLicensingOption;
      return permission(actor, roles) ? { actorId: actor.id,
        canReadCustomerDocuments: catalogClientsReadEnabled() && canViewClients(actor, roles) } : { status: 403 as const };
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (status === 401 || status === 403) return { status };
      throw error;
    }
}
const readInventorySources = (actorId: string) => readAuthorizedCatalogSourceIds({ actorId, environment: environment() });

const standalone = createCatalogMasterInventoryHttp({
  enabled: () => catalogFullReadEnabled() || catalogObservedInventoryEnabled(),
  authorize: authorizeInventory,
  readSources: readInventorySources,
  read: query => (catalogObservedInventoryEnabled() ? readSqlCatalogObservedInventory : readSqlCatalogMasterInventory)(
    { ...query, environment: environment(), matchKeyVersion: matchKeyVersion() }),
});
const standaloneV2 = createCatalogObservedInventoryV2Http({
  readRevision,
  authorize: authorizeInventory,
  readSources: readInventorySources,
  read: query => readSqlCatalogObservedInventoryV2({ ...query, environment: environment(), matchKeyVersion: matchKeyVersion() }),
  readDocuments: (query, ids, revisionStamp) => readCatalogObservedInventoryDocuments(
    { ...query, revisionStamp, environment: environment(), matchKeyVersion: matchKeyVersion() }, ids),
});
for (const view of ["domains", "databases", "licenses"] as const) {
  app.http(`catalogMasterInventory_${view}`, {
    route: `catalog/inventory/${view}`, methods: ["GET"], authLevel: "anonymous",
    handler: request => (catalogDirectoryV2Enabled() && request.query.has("v") ? standaloneV2 : standalone)(request, view),
  });
}
