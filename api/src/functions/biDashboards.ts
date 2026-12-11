import { app, type HttpRequest, type HttpResponseInit } from "@azure/functions";
import { z } from "zod";
import { writeAuditLog } from "../lib/audit";
import { loadUserProfile, requireUser } from "../lib/auth";
import {
  ApplySchema,
  BI_PERMISSIONS,
  BI_ROUTES,
  BiDashboardError,
  DatabaseOnlySchema,
  LinkCheckSchema,
  type AuditWriter,
  type BiActor,
  type BiDashboardOpener,
  type BiDashboardTypeStore,
  type LinkVerifier,
  type WizardType,
} from "../lib/biDashboardContract";
import { openBiDashboardDatabase } from "../lib/biDashboardDatabase";
import { createPowerBiLinkVerifier } from "../lib/biDashboardLink";
import { applyBiDashboards, checkBiDatabase, listBiUsers, validateApplyInput } from "../lib/biDashboardSetup";
import { createBiDashboardTypeSqlStore } from "../lib/biDashboardTypesSqlRepository";
import { enforceRequestRateLimit, RATE_LIMIT_POLICIES } from "../lib/rateLimit";
import { loadRoleDefinitions } from "../lib/roleDefinitionStore";
import { hasPermissionWithRoleDefinitions } from "../lib/taskAccess";

/*
  Tableros BI — asistente (ESPEC §8). Copia de companyLogo.ts.

  Seguridad: el cuerpo trae servidor, usuario y contraseña de SQL de la
  compañía. Nunca se registra (context.log), nunca se audita y nunca se
  devuelve. Tampoco se auditan los enlaces de los tableros. Los errores salen
  con mensajes controlados; jamás el detalle de SQL Server.
*/

export type BiDashboardHandlerDependencies = {
  authenticate(req: HttpRequest): Promise<BiActor | null>;
  rateLimit?(req: HttpRequest, actor: BiActor): Promise<HttpResponseInit | null>;
  openDatabase: BiDashboardOpener;
  typeStore: BiDashboardTypeStore;
  audit: AuditWriter;
  verifyLink: LinkVerifier;
};

type Handler = (req: HttpRequest) => Promise<HttpResponseInit>;

export const BI_SAFE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;
export const BI_MAX_BODY_BYTES = 64 * 1024;
const UNKNOWN_KEYS = "La solicitud trae datos que no se esperan.";

export async function authenticateBiRequest(req: HttpRequest): Promise<BiActor | null> {
  const authenticated = await requireUser(req);
  const profile = await loadUserProfile(authenticated);
  if (!profile) return null;
  const definitions = await loadRoleDefinitions();
  return {
    id: profile.id,
    email: profile.email,
    canView: hasPermissionWithRoleDefinitions(profile, BI_PERMISSIONS.view, definitions),
    canApply: hasPermissionWithRoleDefinitions(profile, BI_PERMISSIONS.apply, definitions),
  };
}

export function withBiHeaders(response: HttpResponseInit): HttpResponseInit {
  const existing = new Headers(response.headers as ConstructorParameters<typeof Headers>[0]);
  const headers: Record<string, string> = {};
  existing.forEach((value, key) => { headers[key] = value; });
  return { ...response, headers: { ...headers, ...BI_SAFE_HEADERS } };
}

/** Lee el cuerpo con límite de tamaño. Nunca se registra. */
export async function readBiJson(req: HttpRequest, maxBytes = BI_MAX_BODY_BYTES): Promise<unknown> {
  const tooLarge = () => new BiDashboardError("La solicitud es demasiado grande.", 413, { stage: "validation" });
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw tooLarge();
  try {
    return JSON.parse(text);
  } catch {
    throw new BiDashboardError("La solicitud no tiene un formato válido.", 400, { stage: "validation" });
  }
}

export function firstBiIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Datos no válidos.";
  if (issue.code === "unrecognized_keys") return UNKNOWN_KEYS;
  if (issue.code === "invalid_type") return "Faltan datos en la solicitud o no tienen el formato esperado.";
  return issue.message || "Datos no válidos.";
}

export function parseBiBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BiDashboardError(firstBiIssue(parsed.error), 400, { stage: "validation" });
  return parsed.data;
}

export function biFailure(error: unknown): HttpResponseInit {
  if (error instanceof BiDashboardError) return { status: error.status, jsonBody: { error: error.message, ...error.details } };
  const status = (error as { status?: unknown })?.status;
  if (status === 401) return { status: 401, jsonBody: { error: "No autenticado." } };
  if (status === 403) return { status: 403, jsonBody: { error: "No tiene permisos." } };
  return { status: 500, jsonBody: { error: "No fue posible completar la operación. Intente de nuevo." } };
}

export function createBiDashboardHandlers(deps: BiDashboardHandlerDependencies) {
  const guarded = (
    run: (req: HttpRequest, actor: BiActor) => Promise<HttpResponseInit>,
    options: { requireApply?: boolean } = {},
  ): Handler => async (req) => {
    try {
      const actor = await deps.authenticate(req);
      if (!actor) return withBiHeaders({ status: 401, jsonBody: { error: "No autenticado." } });
      if (!actor.canView) return withBiHeaders({ status: 403, jsonBody: { error: "No tiene permiso para usar Tableros BI." } });
      if (options.requireApply && !actor.canApply) {
        return withBiHeaders({ status: 403, jsonBody: { error: "No tiene permiso para aplicar tableros BI." } });
      }
      const limited = deps.rateLimit ? await deps.rateLimit(req, actor) : null;
      if (limited) return withBiHeaders(limited);
      return withBiHeaders(await run(req, actor));
    } catch (error) {
      return withBiHeaders(biFailure(error));
    }
  };

  const databaseCheck = guarded(async (req) => {
    const { database } = parseBiBody(DatabaseOnlySchema, await readBiJson(req));
    return { status: 200, jsonBody: await checkBiDatabase(database, deps) };
  });

  const users = guarded(async (req) => {
    const { database } = parseBiBody(DatabaseOnlySchema, await readBiJson(req));
    return { status: 200, jsonBody: await listBiUsers(database, deps) };
  });

  const linkCheck = guarded(async (req) => {
    const { url } = parseBiBody(LinkCheckSchema, await readBiJson(req));
    return { status: 200, jsonBody: await deps.verifyLink(url) };
  });

  const wizardTypes = guarded(async () => {
    const types: WizardType[] = (await deps.typeStore.list())
      .filter((type) => type.active)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
      .map((type) => ({ id: type.id, name: type.name, jsonType: type.jsonType, menuCode: type.menuCode, sortOrder: type.sortOrder, available: true }));
    return { status: 200, jsonBody: { types } };
  });

  const apply = guarded(async (req, actor) => {
    const input = parseBiBody(ApplySchema, await readBiJson(req));
    // Cuerpo inválido (typeId repetido, enlace mal formado) → 400 antes de auditar.
    const validated = validateApplyInput(input);
    const databaseName = input.database.databaseName;
    const base = {
      entityType: "biDashboards",
      entityId: databaseName,
      companyName: databaseName,
      performedBy: actor.id,
      performedByEmail: actor.email,
    };
    // Auditoría OBLIGATORIA antes de tocar la base. Nunca servidor, usuario,
    // contraseña ni enlaces: solo nombre de la base, tipos y conteos.
    try {
      await deps.audit({
        ...base,
        action: "bi_dashboards_apply_requested",
        metadata: { typeIds: validated.dashboards.map((item) => item.typeId), dashboardCount: validated.dashboards.length, userCount: validated.userIds.length },
      });
    } catch {
      return {
        status: 503,
        jsonBody: { error: "No fue posible registrar la auditoría. No se cambió nada: intente de nuevo en unos minutos.", stage: "audit", databaseChanged: false },
      };
    }

    let result;
    try {
      result = await applyBiDashboards(input, deps);
    } catch (error) {
      const details = error instanceof BiDashboardError ? error.details : {};
      const status = error instanceof BiDashboardError ? error.status : 500;
      await Promise.resolve()
        .then(() => deps.audit({
          ...base,
          action: "bi_dashboards_apply_failed",
          metadata: {
            stage: String(details.stage ?? "unknown"),
            status,
            databaseChanged: details.databaseChanged ?? false,
            userCount: validated.userIds.length,
          },
        }))
        .catch(() => undefined);
      throw error;
    }

    // La base YA cambió: si este registro falla se informa sin ocultar el cambio.
    const auditRecorded = await Promise.resolve()
      .then(() => deps.audit({
        ...base,
        action: "bi_dashboards_applied",
        metadata: {
          dashboards: result.dashboards.map((item) => ({ tipo: item.tipo, action: item.action })),
          userCount: validated.userIds.length,
          permissionsInserted: result.permissionsInserted,
          targets: result.usersAffected,
        },
      }))
      .then(() => true, () => false);
    return { status: 200, jsonBody: { ...result, auditRecorded } };
  }, { requireApply: true });

  return { databaseCheck, users, linkCheck, apply, wizardTypes };
}

export function defaultBiDashboardDependencies(): BiDashboardHandlerDependencies {
  return {
    authenticate: authenticateBiRequest,
    rateLimit: (req, actor) => enforceRequestRateLimit(req, "bi_dashboards", actor.id, RATE_LIMIT_POLICIES.biDashboards),
    openDatabase: openBiDashboardDatabase,
    typeStore: createBiDashboardTypeSqlStore(),
    audit: writeAuditLog,
    verifyLink: createPowerBiLinkVerifier(),
  };
}

/** Registro explícito: index.ts lo llama una vez; importar este módulo en pruebas no registra rutas. */
export function registerBiDashboardRoutes(deps: BiDashboardHandlerDependencies = defaultBiDashboardDependencies()): void {
  const handlers = createBiDashboardHandlers(deps);
  app.http("biDashboardsDatabaseCheck", { route: BI_ROUTES.databaseCheck, methods: ["POST"], authLevel: "anonymous", handler: handlers.databaseCheck });
  app.http("biDashboardsUsers", { route: BI_ROUTES.users, methods: ["POST"], authLevel: "anonymous", handler: handlers.users });
  app.http("biDashboardsLinkCheck", { route: BI_ROUTES.linkCheck, methods: ["POST"], authLevel: "anonymous", handler: handlers.linkCheck });
  app.http("biDashboardsApply", { route: BI_ROUTES.apply, methods: ["POST"], authLevel: "anonymous", handler: handlers.apply });
  app.http("biDashboardsWizardTypes", { route: BI_ROUTES.wizardTypes, methods: ["GET"], authLevel: "anonymous", handler: handlers.wizardTypes });
}
