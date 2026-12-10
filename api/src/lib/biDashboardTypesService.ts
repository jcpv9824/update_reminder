import {
  BI_LIMITS,
  BiDashboardError,
  type BiDashboardType,
  type BiDashboardTypeStore,
  type BiTypesActor,
} from "./biDashboardContract";

/*
  Tipos de tablero BI (ESPEC §7 y §15.1). El servicio valida y normaliza los
  campos (trim, código en mayúsculas); el store SQL hace cumplir duplicados,
  rowVersion y «tipo usado» dentro de su transacción. No hay borrado:
  desactivar = active:false.
*/

export const TYPE_FIELD_MESSAGES = {
  name: "Escriba el nombre en el portal (máximo 80 caracteres).",
  jsonType: "Escriba el tipo en la lista (máximo 50 caracteres, sin comillas).",
  menuCode: "El código de menú debe ser INF seguido de números (por ejemplo INF30) y no puede ser INF ni INF2.",
  order: "La lista de tipos cambió. Recargue la página.",
} as const;

export type TypeFields = { name: string; jsonType: string; menuCode: string };
export type TypeUpdateFields = TypeFields & { active: boolean; rowVersion: string };

export interface BiDashboardTypesService {
  list(): Promise<BiDashboardType[]>;
  create(input: TypeFields, actor: BiTypesActor): Promise<BiDashboardType>;
  update(id: number, input: TypeUpdateFields, actor: BiTypesActor): Promise<BiDashboardType>;
  reorder(ids: number[], actor: BiTypesActor): Promise<BiDashboardType[]>;
}

const invalid = (message: string) => new BiDashboardError(message, 400, { stage: "validation" });

export function normalizeTypeFields(input: TypeFields): TypeFields {
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > BI_LIMITS.maxTypeNameLength) throw invalid(TYPE_FIELD_MESSAGES.name);
  // v1.3: NFC y solo letras latinas (con tildes y ñ); empieza por letra o dígito.
  const jsonType = String(input.jsonType ?? "").normalize("NFC").trim();
  if (jsonType.length < 1 || jsonType.length > BI_LIMITS.maxJsonTypeLength || !/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9][A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 \-_.()]*$/.test(jsonType)) {
    throw invalid(TYPE_FIELD_MESSAGES.jsonType);
  }
  const menuCode = String(input.menuCode ?? "").trim().toUpperCase();
  if (!BI_LIMITS.menuCodePattern.test(menuCode) || (BI_LIMITS.containerMenuCodes as readonly string[]).includes(menuCode)) {
    throw invalid(TYPE_FIELD_MESSAGES.menuCode);
  }
  return { name, jsonType, menuCode };
}

export function createBiDashboardTypesService(store: BiDashboardTypeStore): BiDashboardTypesService {
  return {
    async list() {
      return [...(await store.list())].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    },
    async create(input, actor) {
      return store.create(normalizeTypeFields(input), actor.id);
    },
    async update(id, input, actor) {
      if (!Number.isInteger(id) || id < 1) throw new BiDashboardError("No se encontró el tipo.", 404);
      const fields = normalizeTypeFields(input);
      if (typeof input.active !== "boolean" || typeof input.rowVersion !== "string" || input.rowVersion.trim() === "") {
        throw invalid("Faltan datos del tipo. Recargue la página.");
      }
      return store.update(id, { ...fields, active: input.active, rowVersion: input.rowVersion.trim() }, actor.id);
    },
    async reorder(ids, actor) {
      if (ids.length === 0 || new Set(ids).size !== ids.length || ids.some((id) => !Number.isInteger(id) || id < 1)) {
        throw invalid(TYPE_FIELD_MESSAGES.order);
      }
      return store.reorder(ids, actor.id);
    },
  };
}
