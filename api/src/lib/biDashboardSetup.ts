import { createHash } from "node:crypto";
import {
  BI_LIMITS,
  BiDashboardError,
  type ApplyInput,
  type ApplyResponse,
  type BiDashboardOpener,
  type BiDashboardSession,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiErrorBody,
  type BiInspection,
  type DatabaseCheck,
  type DatabaseCheckResponse,
  type UsersResponse,
  type WizardType,
} from "./biDashboardContract";
import { dashboardsFingerprint, mergeDashboards, parseDashboardsJson, type StoredDashboard } from "./biDashboardJson";
import { normalizeDashboardUrl } from "./biDashboardLink";
import { CommitOutcomeUnknownError, databaseErrorMessage, parseServer, type CompanyDatabase } from "./companyDatabase";

/*
  Tableros BI — servicio (ESPEC §3.2, §6).

  database/check y users solo leen. apply escribe en UNA transacción de la
  sesión (enlaces + permisos) y solo después de validar todo, revisar la base
  y comprobar la huella que la persona confirmó. Garantía: cualquier error
  devuelve databaseChanged=false, salvo el COMMIT incierto ("unknown").
  Nunca se incluyen servidor, usuario, contraseña ni enlaces en los errores.
*/

export type BiDashboardSetupDeps = { openDatabase: BiDashboardOpener; typeStore: BiDashboardTypeStore };

const CONTAINER_CODES: readonly string[] = BI_LIMITS.containerMenuCodes;

const MESSAGES = {
  stale: "La lista de tableros de la base cambió desde que la revisó. No se cambió nada: pruebe la conexión de nuevo.",
  commitUnknown: "No fue posible confirmar si se guardaron los tableros y se aplicaron los permisos (se perdió la conexión al confirmar). Revise los tableros y los permisos antes de reintentar.",
  repeatedType: "Agregó dos tableros del mismo tipo. Deje un solo tablero por tipo.",
  unavailableTypes: "Algún tipo de tablero ya no está disponible. Recargue la página y revise los tableros.",
  unavailableInDatabase: "Algún tipo de tablero no tiene su opción de menú en esa base. No se cambió nada.",
} as const;

const sameCode = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

function activeTypes(types: BiDashboardType[]): BiDashboardType[] {
  return types.filter((type) => type.active).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

/** La confirmación cubre el destino, el JSON observado y el catálogo revisado; nunca credenciales. */
export function biDashboardConfirmationToken(
  target: Pick<CompanyDatabase, "server" | "databaseName">,
  rawFingerprint: string,
  types: readonly BiDashboardType[],
): string {
  const { host, port } = parseServer(target.server);
  // DNS es insensible a mayúsculas. SQL Server puede distinguirlas según su colación.
  const identity = [host.toLowerCase(), port, target.databaseName];
  const snapshot = types.filter(({ active }) => active).sort((a, b) => a.id - b.id)
    .map(({ id, rowVersion, menuCode, jsonType }) => [id, rowVersion, menuCode, jsonType]);
  return createHash("sha256").update(JSON.stringify(["portal-sag-web:bi-confirmation:v2", identity, rawFingerprint, snapshot])).digest("hex");
}

/** Error con la garantía explícita de que la base de la compañía no cambió. */
function unchanged(error: unknown, stage: NonNullable<BiErrorBody["stage"]> = "database"): BiDashboardError {
  if (error instanceof BiDashboardError) {
    const resolvedStage = error.details.stale ? "confirmation" : (error.details.stage ?? stage);
    return new BiDashboardError(error.message, error.status, { ...error.details, stage: resolvedStage, databaseChanged: false });
  }
  const translated = databaseErrorMessage(error);
  return new BiDashboardError(translated.message, translated.status, { stage, databaseChanged: false });
}

type Evaluation = {
  checks: DatabaseCheck[];
  blocking: boolean;
  items: StoredDashboard[];
  types: WizardType[];
};

/** Arma los chequeos de §3.2 a partir de la inspección (función pura). */
function evaluateInspection(database: CompanyDatabase, inspection: BiInspection, types: BiDashboardType[]): Evaluation {
  const checks: DatabaseCheck[] = [];
  const existing = (code: string) => inspection.existingMenuCodes.some((item) => sameCode(item, code));

  if (inspection.databaseName.trim().toLowerCase() !== database.databaseName.trim().toLowerCase()) {
    checks.push({ key: "connection", status: "error", message: "El servidor abrió una base distinta a la solicitada. Revise el nombre de la base de datos." });
  } else {
    checks.push({ key: "connection", status: "ok", message: `Conexión cifrada a la base ${database.databaseName}.` });
  }

  let parametrosOk = false;
  if (!inspection.hasParametrosWeb) {
    checks.push({ key: "parametros_web", status: "error", message: "Esa base no tiene la tabla parametros_web. Revise que sea la base de SAG Web de la compañía." });
  } else if (!inspection.hasPowerBiColumn) {
    checks.push({ key: "parametros_web", status: "error", message: "La tabla parametros_web no tiene la columna PowerBiTableros: esta base no tiene los tableros BI instalados. Corra primero los scripts web que la crean." });
  } else if (inspection.parametrosRows !== 1) {
    checks.push({ key: "parametros_web", status: "error", message: `parametros_web tiene ${inspection.parametrosRows} filas y SAG Web usa una sola. Revise la base: no se cambió nada.` });
  } else {
    parametrosOk = true;
    checks.push({ key: "parametros_web", status: "ok", message: "parametros_web con la columna PowerBiTableros." });
  }

  let items: StoredDashboard[] = [];
  if (!parametrosOk) {
    checks.push({ key: "dashboards_json", status: "error", message: "No se pudo leer la lista de tableros." });
  } else {
    const parsed = parseDashboardsJson(inspection.rawJson);
    if (parsed.ok) {
      items = parsed.items;
      checks.push({ key: "dashboards_json", status: "ok", message: `Lista de tableros actual: ${items.length} tablero(s).` });
    } else {
      checks.push({ key: "dashboards_json", status: "error", message: `La lista de tableros guardada en la base no se puede leer: ${parsed.message}. Corríjala antes de continuar.` });
    }
  }

  if (inspection.missingObjects.length > 0) {
    checks.push({ key: "tables", status: "error", message: `Faltan en la base: ${inspection.missingObjects.join(", ")}. Actualice primero la base con los scripts de SAG Web.` });
  } else {
    checks.push({ key: "tables", status: "ok", message: "Tablas de usuarios, terceros, permisos y menú." });
  }

  if (!inspection.canUpdateParametros && !inspection.canInsertPermissions) {
    checks.push({ key: "write_permissions", status: "error", message: "El usuario de SQL no tiene permiso para actualizar parametros_web ni para insertar en usuarios_permisos_web en esa base." });
  } else if (!inspection.canUpdateParametros) {
    checks.push({ key: "write_permissions", status: "error", message: "El usuario de SQL no tiene permiso para actualizar parametros_web en esa base." });
  } else if (!inspection.canInsertPermissions) {
    checks.push({ key: "write_permissions", status: "error", message: "El usuario de SQL no tiene permiso para insertar en usuarios_permisos_web en esa base." });
  } else {
    checks.push({ key: "write_permissions", status: "ok", message: "El usuario de SQL puede escribir los tableros y los permisos." });
  }

  const missingContainers = CONTAINER_CODES.filter((code) => !existing(code));
  if (missingContainers.length > 0) {
    checks.push({ key: "container_menu_codes", status: "error", message: `Faltan las opciones de menú ${missingContainers.join(", ")} en Menu_Web. Corra primero el script de menú de SAG Web.` });
  } else {
    checks.push({ key: "container_menu_codes", status: "ok", message: "Opciones de menú INF e INF2." });
  }

  const wizardTypes: WizardType[] = types.map((type) => {
    const available = existing(type.menuCode);
    checks.push(available
      ? { key: `menu_code:${type.id}`, status: "ok", message: `Opción de menú ${type.menuCode} (${type.name}).` }
      : { key: `menu_code:${type.id}`, status: "warn", message: `No existe la opción de menú ${type.menuCode} (${type.name}): ese tipo no se podrá escoger en esta base.` });
    return { id: type.id, name: type.name, jsonType: type.jsonType, menuCode: type.menuCode, sortOrder: type.sortOrder, available };
  });

  const blocking = checks.some((check) => check.status === "error");
  return { checks, blocking, items: blocking ? [] : items, types: wizardTypes };
}

function inspectionCodes(types: BiDashboardType[]): string[] {
  return [...CONTAINER_CODES, ...types.map((type) => type.menuCode)];
}

async function openSession(database: CompanyDatabase, deps: BiDashboardSetupDeps): Promise<BiDashboardSession> {
  try {
    return await deps.openDatabase(database);
  } catch (error) {
    throw unchanged(error);
  }
}

/** Prueba la conexión y revisa la base. No escribe nada. */
export async function checkBiDatabase(database: CompanyDatabase, deps: BiDashboardSetupDeps): Promise<DatabaseCheckResponse> {
  const types = activeTypes(await deps.typeStore.list());
  const session = await openSession(database, deps);
  let inspection: BiInspection;
  try {
    inspection = await session.inspect(inspectionCodes(types));
  } catch (error) {
    throw unchanged(error);
  } finally {
    await session.close().catch(() => undefined);
  }
  const evaluation = evaluateInspection(database, inspection, types);
  return {
    databaseName: database.databaseName,
    checks: evaluation.checks,
    blocking: evaluation.blocking,
    dashboards: evaluation.items.map((item) => ({ id: item.id, tipo: item.tipo, url: item.url })),
    fingerprint: evaluation.blocking ? "" : biDashboardConfirmationToken(database, dashboardsFingerprint(inspection.rawJson), types),
    types: evaluation.types,
  };
}

/** Usuarios activos con correo web. No escribe nada. */
export async function listBiUsers(database: CompanyDatabase, deps: BiDashboardSetupDeps): Promise<UsersResponse> {
  const session = await openSession(database, deps);
  try {
    return await session.listUsers(BI_LIMITS.maxUsersListed);
  } catch (error) {
    throw unchanged(error);
  } finally {
    await session.close().catch(() => undefined);
  }
}

export type ValidatedApply = {
  dashboards: Array<{ typeId: number; url: string }>;
  userIds: number[];
};

/**
 * Validación sin base de datos (ESPEC §6 paso 1-2): typeId sin repetir y cada
 * enlace normalizado. La usa también el handler para responder 400 antes de la
 * auditoría previa.
 */
export function validateApplyInput(input: ApplyInput): ValidatedApply {
  const seen = new Set<number>();
  for (const dashboard of input.dashboards) {
    if (seen.has(dashboard.typeId)) {
      throw new BiDashboardError(MESSAGES.repeatedType, 400, { stage: "validation", databaseChanged: false });
    }
    seen.add(dashboard.typeId);
  }
  const dashboards = input.dashboards.map((dashboard) => {
    const normalized = normalizeDashboardUrl(dashboard.url);
    if (normalized.error) throw new BiDashboardError(normalized.error, 400, { stage: "validation", databaseChanged: false });
    return { typeId: dashboard.typeId, url: normalized.url };
  });
  return { dashboards, userIds: [...new Set(input.userIds)] };
}

export async function applyBiDashboards(input: ApplyInput, deps: BiDashboardSetupDeps): Promise<Omit<ApplyResponse, "auditRecorded">> {
  const { database } = input;
  const validated = validateApplyInput(input);

  const types = activeTypes(await deps.typeStore.list());
  const byId = new Map(types.map((type) => [type.id, type]));
  const unavailable = validated.dashboards.filter((dashboard) => !byId.has(dashboard.typeId)).map((dashboard) => dashboard.typeId);
  if (unavailable.length > 0) {
    throw new BiDashboardError(MESSAGES.unavailableTypes, 409, { stage: "validation", databaseChanged: false, unavailableTypeIds: unavailable });
  }
  const selected = validated.dashboards.map((dashboard) => ({ type: byId.get(dashboard.typeId)!, url: dashboard.url }));

  const session = await openSession(database, deps);
  let newJson: string;
  let merged: ReturnType<typeof mergeDashboards>;
  let outcome: { permissionsInserted: number; targets: number };
  try {
    let inspection: BiInspection;
    try {
      inspection = await session.inspect(inspectionCodes(types));
    } catch (error) {
      throw unchanged(error);
    }
    const evaluation = evaluateInspection(database, inspection, types);
    if (evaluation.blocking) {
      const first = evaluation.checks.find((check) => check.status === "error")!;
      throw new BiDashboardError(first.message, 409, { stage: "database", databaseChanged: false });
    }
    const expectedFingerprint = dashboardsFingerprint(inspection.rawJson);
    if (biDashboardConfirmationToken(database, expectedFingerprint, types) !== input.confirmationToken) {
      throw new BiDashboardError(MESSAGES.stale, 409, { stale: true, stage: "confirmation", databaseChanged: false });
    }
    const missingInDatabase = selected
      .filter(({ type }) => !inspection.existingMenuCodes.some((code) => sameCode(code, type.menuCode)))
      .map(({ type }) => type.id);
    if (missingInDatabase.length > 0) {
      throw new BiDashboardError(MESSAGES.unavailableInDatabase, 409, { stage: "database", databaseChanged: false, unavailableTypeIds: missingInDatabase });
    }

    merged = mergeDashboards(
      evaluation.items,
      selected.map(({ type, url }) => ({ jsonType: type.jsonType, url })),
      types.map((type) => type.jsonType),
    );
    newJson = merged.json;
    const menuCodes: string[] = [];
    for (const code of [...CONTAINER_CODES, ...selected.map(({ type }) => type.menuCode)]) {
      if (!menuCodes.some((item) => sameCode(item, code))) menuCodes.push(code);
    }

    try {
      // Portal SQL must commit the freeze before the customer transaction starts.
      // Keep the conservative freeze even if the other database later fails or cannot confirm COMMIT.
      await deps.typeStore.reserveForApply(selected.map(({ type: { id, rowVersion } }) => ({ id, rowVersion })));
    } catch (error) {
      if (error instanceof BiDashboardError) throw unchanged(error);
      throw new BiDashboardError("No fue posible proteger los tipos de tablero. No se cambió la base de la compañía. Intente de nuevo.", 503,
        { stage: "database", databaseChanged: false });
    }
    try {
      outcome = await session.apply({ expectedFingerprint, newJson, userIds: validated.userIds, menuCodes });
    } catch (error) {
      if (!(error instanceof CommitOutcomeUnknownError)) throw unchanged(error);
      // A matching JSON cannot attribute either the write or any permission insert to this attempt.
      throw new BiDashboardError(MESSAGES.commitUnknown, 502, { stage: "commit", databaseChanged: "unknown" });
    }
  } finally {
    await session.close().catch(() => undefined);
  }

  return {
    databaseName: database.databaseName,
    databaseChanged: true,
    dashboards: merged.actions,
    orderBefore: merged.orderBefore,
    orderAfter: merged.orderAfter,
    permissionsInserted: outcome.permissionsInserted,
    usersAffected: outcome.targets,
  };
}
