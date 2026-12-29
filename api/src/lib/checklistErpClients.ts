import type sql from "mssql";
import { projectChecklistErpNames, selectCatalogCustomerDirectory, type CatalogDirectoryInput } from "./catalogCustomerDirectory";
import { readSqlCatalogCustomerSnapshots } from "./catalogCustomerSnapshotsSqlRepository";
import { readAuthorizedCatalogSourceIdsInTransaction } from "./catalogSourceAccessSqlRepository";
import { catalogClientsReadEnabled } from "./catalogReadScope";
import { runSqlTransaction } from "./sqlTransaction";
import { FindChecklistClientsSchema } from "./checklistRequestSchemas";
import { ChecklistError } from "./checklistDomain";

type Selection = { search?: string; clientId?: string };
type ChecklistCreateActor = { id: string; canCreate: boolean; isSuperAdmin?: boolean };
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
const unavailable = (reason: "not_configured" | "no_verified_publication" | "timeout" | "unreachable" | "read_failed") =>
  new ChecklistError(503, "erp_unavailable", ({
    not_configured: "La conexión al catálogo ERP no está configurada para este ambiente. Avise al administrador.",
    no_verified_publication: "El catálogo ERP no tiene una publicación verificada vigente. Avise al administrador.",
    timeout: "Se agotó el tiempo de espera al consultar el catálogo ERP. Intente de nuevo.",
    unreachable: "No fue posible conectar con el catálogo ERP. Avise al administrador.",
    read_failed: "No se pudo leer la publicación del catálogo ERP. Intente de nuevo o avise al administrador.",
  })[reason], { reason });

// SQL revalidates the actor, scope and publication fingerprint on every search.
// Only its bounded picker cache keeps the same snapshot alive across requests.
type SearchName = { id: string; name: string; folded: string };
const namesBySnapshot = new WeakMap<CatalogDirectoryInput, SearchName[]>();

/** RN-02: name-only, eligible ERP rows; no SAG-only fallbacks or document fields. */
export function selectChecklistErpClients(input: CatalogDirectoryInput, args: Selection): { id: string; name: string }[] {
  const erp = input.erp.filter((source) => source.state === "verified" && input.allowedSourceIds.has(source.sourceId));
  const eligible = { ...input, erp, sagOnlyCustomers: [], showDocuments: false };
  if (args.clientId) {
    return selectCatalogCustomerDirectory(eligible, { state: "all", web: "all", pageSize: 1 },
      ({ name }) => name.length <= 200, args.clientId,
    ).items.map(({ id, name }) => ({ id, name }));
  }

  let names = namesBySnapshot.get(input);
  if (!names) {
    names = projectChecklistErpNames(eligible)
      .filter(({ name }) => name.length <= 200)
      .map(({ id, name }) => ({ id, name, folded: fold(name) }));
    namesBySnapshot.set(input, names);
  }
  const term = fold(args.search ?? "");
  const matches: { id: string; name: string }[] = [];
  for (const { id, name, folded } of names) {
    if (folded.includes(term)) matches.push({ id, name });
    if (matches.length === 20) break;
  }
  return matches;
}

async function read(actor: ChecklistCreateActor, args: Selection, existingTransaction?: sql.Transaction) {
  if (!actor.canCreate) throw new ChecklistError(403, "forbidden", "No tiene permiso para crear checklists.");
  const environment = process.env.PORTAL_SAG_ENVIRONMENT?.trim();
  const rawKey = process.env.PORTAL_CATALOG_MATCH_KEY_VERSION ?? "";
  const matchKeyVersion = Number(rawKey);
  if (!catalogClientsReadEnabled() || (environment !== "qa" && environment !== "production") ||
      !/^[1-9][0-9]{0,4}$/.test(rawKey) || matchKeyVersion > 32767) throw unavailable("not_configured");

  const work = async (db: sql.Transaction) => {
    const allowedSourceIds = await readAuthorizedCatalogSourceIdsInTransaction(db, { actorId: actor.id, environment });
    if (allowedSourceIds.size === 0) {
      if (actor.isSuperAdmin) throw unavailable("not_configured");
      throw new ChecklistError(403, "erp_source_forbidden", "No tiene acceso a ninguna fuente ERP. Solicite al administrador acceso a la fuente que necesita.");
    }
    const snapshot = await readSqlCatalogCustomerSnapshots({
      environment, allowedSourceIds, matchKeyVersion, erpOnly: true,
      ...(args.search !== undefined && { actorId: actor.id, erpAutocomplete: true }),
    }, db);
    if (!snapshot.erp.some((source) => source.state === "verified" && allowedSourceIds.has(source.sourceId))) throw unavailable("no_verified_publication");
    return selectChecklistErpClients(snapshot, args);
  };
  try { return existingTransaction ? await work(existingTransaction) : await runSqlTransaction(work); }
  catch (error) {
    if (error instanceof ChecklistError) throw error;
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
    throw unavailable(code === "ETIMEOUT" ? "timeout" : code === "ESOCKET" || code === "ENOTOPEN" ? "unreachable" : "read_failed");
  }
}

export function findChecklistErpClients(actor: ChecklistCreateActor, query: unknown) {
  return read(actor, { search: FindChecklistClientsSchema.parse(query).q });
}
export async function getChecklistErpClient(actor: ChecklistCreateActor, clientId: string) {
  const [client] = await read(actor, { clientId });
  if (!client) throw new ChecklistError(404, "not_found", "El cliente no está disponible en el catálogo ERP autorizado.");
  return client;
}

export async function resolveChecklistErpClient(actor: ChecklistCreateActor, clientId: string, transaction: sql.Transaction) {
  const [result] = await read(actor, { clientId }, transaction);
  if (!result) throw new ChecklistError(400, "invalid_client", "Seleccione un cliente de la lista");
  return result;
}
