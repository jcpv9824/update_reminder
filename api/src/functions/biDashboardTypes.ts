import { app, type HttpRequest, type HttpResponseInit } from "@azure/functions";
import { writeAuditLog } from "../lib/audit";
import { loadUserProfile, requireUser } from "../lib/auth";
import {
  BI_PERMISSIONS,
  BI_ROUTES,
  BiDashboardError,
  TypeCreateSchema,
  TypesOrderSchema,
  TypeUpdateSchema,
  type AuditWriter,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiTypesActor,
} from "../lib/biDashboardContract";
import { createBiDashboardTypesService } from "../lib/biDashboardTypesService";
import { createBiDashboardTypeSqlStore } from "../lib/biDashboardTypesSqlRepository";
import { loadRoleDefinitions } from "../lib/roleDefinitionStore";
import { hasPermissionWithRoleDefinitions } from "../lib/taskAccess";
import { biFailure, parseBiBody, readBiJson, withBiHeaders } from "./biDashboards";

/*
  Configuración › Tipos de tablero BI (ESPEC §7, §8). Handlers inyectables y
  registro explícito, como checklistTemplates.ts. La auditoría se escribe
  después del cambio; si falla, el cambio no se revierte.
*/

export type BiDashboardTypeHandlerDependencies = {
  authenticate(req: HttpRequest): Promise<BiTypesActor | null>;
  store: BiDashboardTypeStore;
  audit: AuditWriter;
};

type Handler = (req: HttpRequest) => Promise<HttpResponseInit>;

export async function authenticateBiTypesRequest(req: HttpRequest): Promise<BiTypesActor | null> {
  const authenticated = await requireUser(req);
  const profile = await loadUserProfile(authenticated);
  if (!profile) return null;
  const definitions = await loadRoleDefinitions();
  return {
    id: profile.id,
    email: profile.email,
    canManageTypes: hasPermissionWithRoleDefinitions(profile, BI_PERMISSIONS.typesView, definitions),
  };
}

function typeIdFrom(req: HttpRequest): number {
  const raw = String(req.params?.id ?? "");
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(id) || id < 1) throw new BiDashboardError("No se encontró el tipo.", 404);
  return id;
}

export function createBiDashboardTypeHandlers(deps: BiDashboardTypeHandlerDependencies) {
  const service = createBiDashboardTypesService(deps.store);

  const guarded = (run: (req: HttpRequest, actor: BiTypesActor) => Promise<HttpResponseInit>): Handler => async (req) => {
    try {
      const actor = await deps.authenticate(req);
      if (!actor) return withBiHeaders({ status: 401, jsonBody: { error: "No autenticado." } });
      if (!actor.canManageTypes) return withBiHeaders({ status: 403, jsonBody: { error: "No tiene permiso para administrar los tipos de tablero BI." } });
      return withBiHeaders(await run(req, actor));
    } catch (error) {
      return withBiHeaders(biFailure(error));
    }
  };

  const audit = async (actor: BiTypesActor, action: string, type: { id: number } | null, metadata: Record<string, unknown>) => {
    await Promise.resolve()
      .then(() => deps.audit({
        entityType: "biDashboardType",
        entityId: type ? String(type.id) : "order",
        action,
        performedBy: actor.id,
        performedByEmail: actor.email,
        metadata,
      }))
      .catch(() => undefined);
  };

  const describe = (type: BiDashboardType) => ({ typeId: type.id, name: type.name, jsonType: type.jsonType, menuCode: type.menuCode, active: type.active });

  return {
    list: guarded(async () => ({ status: 200, jsonBody: { types: await service.list() } })),

    create: guarded(async (req, actor) => {
      const input = parseBiBody(TypeCreateSchema, await readBiJson(req));
      const created = await service.create(input, actor);
      await audit(actor, "bi_dashboard_type_created", created, describe(created));
      return { status: 201, jsonBody: created };
    }),

    update: guarded(async (req, actor) => {
      const id = typeIdFrom(req);
      const input = parseBiBody(TypeUpdateSchema, await readBiJson(req));
      const updated = await service.update(id, input, actor);
      await audit(actor, "bi_dashboard_type_updated", updated, describe(updated));
      return { status: 200, jsonBody: updated };
    }),

    reorder: guarded(async (req, actor) => {
      const { ids } = parseBiBody(TypesOrderSchema, await readBiJson(req));
      const types = await service.reorder(ids, actor);
      await audit(actor, "bi_dashboard_types_reordered", null, { typeIds: types.map((type) => type.id) });
      return { status: 200, jsonBody: { types } };
    }),
  };
}

export function defaultBiDashboardTypeDependencies(): BiDashboardTypeHandlerDependencies {
  return { authenticate: authenticateBiTypesRequest, store: createBiDashboardTypeSqlStore(), audit: writeAuditLog };
}

/** Registro explícito: index.ts lo llama una vez; importar este módulo en pruebas no registra rutas. */
export function registerBiDashboardTypeRoutes(deps: BiDashboardTypeHandlerDependencies = defaultBiDashboardTypeDependencies()): void {
  const handlers = createBiDashboardTypeHandlers(deps);
  app.http("biDashboardTypesCollection", {
    route: BI_ROUTES.types, methods: ["GET", "POST"], authLevel: "anonymous",
    handler: (req) => (req.method === "GET" ? handlers.list(req) : handlers.create(req)),
  });
  app.http("biDashboardTypesOrder", { route: BI_ROUTES.typesOrder, methods: ["PUT"], authLevel: "anonymous", handler: handlers.reorder });
  // {id:int}: «order» nunca se confunde con un id.
  app.http("biDashboardTypeResource", { route: BI_ROUTES.typeById.replace("{id}", "{id:int}"), methods: ["PATCH"], authLevel: "anonymous", handler: handlers.update });
}
