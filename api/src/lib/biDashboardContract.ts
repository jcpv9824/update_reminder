import { z } from "zod";
import { CompanyDatabaseSchema } from "./companyDatabase";

/*
  CONTRATO CONGELADO — Tableros BI (Implementación) y Tipos de tablero BI (Configuración).
  Especificación: docs/tableros-bi/ESPEC_TABLEROS_BI.md. Ejemplos: docs/tableros-bi/contract-examples.json.

  Este archivo es la fuente única de rutas, permisos, cuerpos y respuestas. QA y desarrollo
  trabajan contra él. Cambiarlo requiere aprobación del orquestador.
*/

// ---------------------------------------------------------------- Permisos
export const BI_PERMISSIONS = {
  view: "implementation.bi_dashboards.view",
  apply: "implementation.bi_dashboards.apply",
  typesView: "configuration.bi_dashboard_types.view",
} as const;

// ---------------------------------------------------------------- Rutas (sin /api)
export const BI_ROUTES = {
  databaseCheck: "implementation/bi-dashboards/database/check", // POST  view
  users: "implementation/bi-dashboards/users", // POST  view
  linkCheck: "implementation/bi-dashboards/link/check", // POST  view
  apply: "implementation/bi-dashboards/apply", // POST  view + apply
  wizardTypes: "implementation/bi-dashboards/types", // GET   view (solo activos, ordenados)
  types: "configuration/bi-dashboard-types", // GET (todos, ordenados) · POST crear   typesView
  typeById: "configuration/bi-dashboard-types/{id}", // PATCH editar                     typesView
  typesOrder: "configuration/bi-dashboard-types/order", // PUT reordenar                  typesView
} as const;

/** Frontend: /implementacion/tableros-bi y /configuracion/tipos-tablero-bi */
export const BI_FRONTEND_PATHS = {
  wizard: "/implementacion/tableros-bi",
  types: "/configuracion/tipos-tablero-bi",
} as const;

// ---------------------------------------------------------------- Límites
export const BI_LIMITS = {
  maxUsersListed: 5000,
  maxUserIdsPerApply: 5000,
  maxDashboardsPerApply: 20,
  maxUrlLength: 2000,
  maxTypeNameLength: 80,
  maxJsonTypeLength: 50,
  menuCodePattern: /^INF\d{1,6}$/,
  /** Códigos contenedores que siempre se dan junto al código del tipo. */
  containerMenuCodes: ["INF", "INF2"] as const,
} as const;

const FINGERPRINT = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------- Cuerpos de solicitud
export const DatabaseOnlySchema = z.object({ database: CompanyDatabaseSchema }).strict();

export const LinkCheckSchema = z.object({
  url: z.string().max(BI_LIMITS.maxUrlLength, "El enlace es demasiado largo."),
}).strict();

export const ApplySchema = z.object({
  database: CompanyDatabaseSchema,
  dashboards: z.array(z.object({
    typeId: z.number().int().positive(),
    url: z.string().max(BI_LIMITS.maxUrlLength, "El enlace es demasiado largo."),
  }).strict())
    .min(1, "Agregue al menos un tablero.")
    .max(BI_LIMITS.maxDashboardsPerApply, "Demasiados tableros en una sola aplicación."),
  userIds: z.array(z.number().int().positive()).max(BI_LIMITS.maxUserIdsPerApply, "Demasiados usuarios en una sola aplicación."),
  /** Huella devuelta por database/check. Obligatoria: siempre hay confirmación en pantalla. */
  confirmationToken: z.string().regex(FINGERPRINT, "La confirmación no es válida. Revise de nuevo la conexión."),
}).strict();

export const TypeCreateSchema = z.object({
  name: z.string(),
  jsonType: z.string(),
  menuCode: z.string(),
}).strict();

export const TypeUpdateSchema = z.object({
  name: z.string(),
  jsonType: z.string(),
  menuCode: z.string(),
  active: z.boolean(),
  /** rowversion en base64, tal como vino en el GET. */
  rowVersion: z.string().min(1),
}).strict();

export const TypesOrderSchema = z.object({
  /** Todos los ids existentes (activos e inactivos), en el orden nuevo. */
  ids: z.array(z.number().int().positive()).min(1),
}).strict();

export type ApplyInput = z.infer<typeof ApplySchema>;

// ---------------------------------------------------------------- Respuestas
export type CheckStatus = "ok" | "warn" | "error";

/** Claves fijas de los chequeos de database/check, en este orden. */
export const CHECK_KEYS = [
  "connection", // conexión cifrada y base correcta
  "parametros_web", // tabla + columna PowerBiTableros + exactamente una fila
  "dashboards_json", // el JSON actual se puede leer
  "tables", // usuarios_permisos_web, Menu_Web, usuarios, terceros con sus columnas
  "write_permissions", // UPDATE parametros_web e INSERT usuarios_permisos_web
  "container_menu_codes", // INF e INF2 en Menu_Web
  // luego una por tipo activo: "menu_code:<id>"  (status ok | warn, nunca error)
] as const;

export type DatabaseCheck = { key: string; status: CheckStatus; message: string };

export type ExistingDashboard = { id: number; tipo: string; url: string };

export type WizardType = {
  id: number;
  name: string;
  jsonType: string;
  menuCode: string;
  sortOrder: number;
  /** false si el código de menú no existe en esa base (solo en database/check; en wizardTypes siempre true). */
  available: boolean;
};

export type DatabaseCheckResponse = {
  databaseName: string;
  checks: DatabaseCheck[];
  /** true si algún chequeo tiene status "error": no se puede continuar. */
  blocking: boolean;
  /** Tableros actuales leídos de la base, en su orden. Vacío si blocking por JSON. */
  dashboards: ExistingDashboard[];
  /** dashboardsFingerprint(raw) de biDashboardJson.ts (ESPEC §4). "" si blocking. */
  /** Confirmación opaca de los tableros y tipos revisados; no es la huella interna de SQL. */
  fingerprint: string;
  types: WizardType[];
};

export type BiUser = {
  /** usuarios.ka_nl_tercero */
  id: number;
  /** terceros.sc_nombre */
  name: string;
  /** terceros.n_nit con puntos de miles y "-dígito" si terceros.sc_digito tiene valor. */
  nit: string;
  /** usuarios.ss_login_web (sin espacios a los lados) */
  email: string;
};

export type UsersResponse = { users: BiUser[]; truncated: boolean };

export type LinkCheckResponse = {
  normalizedUrl: string;
  formatOk: boolean;
  /** Mensaje de error de formato (si !formatOk) o de verificación. */
  message?: string;
  reportName?: string;
  /** true = Power BI confirmó el informe; false = la llave no abre ningún informe; "unknown" = no se pudo verificar. */
  reachable: true | false | "unknown";
};

export type DashboardAction = "added" | "replaced";

export type ApplyResponse = {
  databaseName: string;
  databaseChanged: true;
  dashboards: Array<{ tipo: string; action: DashboardAction }>;
  /** Tipos en el orden antes y después de aplicar. */
  orderBefore: string[];
  orderAfter: string[];
  permissionsInserted: number;
  /** Destinos distintos (usuario o perfil) que recibieron al menos un permiso nuevo o ya lo tenían. */
  usersAffected: number;
  auditRecorded: boolean;
};

/** Cuerpo de todo error del asistente. */
export type BiErrorBody = {
  error: string;
  stage?: "validation" | "audit" | "database" | "confirmation" | "commit";
  databaseChanged?: false | "unknown";
  /** 409 cuando la base cambió entre la revisión y el aplicar. */
  stale?: boolean;
  /** 409 cuando algún usuario enviado ya no está activo o no tiene correo. */
  invalidUserIds?: number[];
  /** 409 cuando un tipo no está activo o su código de menú no existe en la base. */
  unavailableTypeIds?: number[];
};

export type BiDashboardType = {
  id: number;
  name: string;
  jsonType: string;
  menuCode: string;
  sortOrder: number;
  active: boolean;
  /** true si ya se usó en un aplicar exitoso: jsonType no se puede cambiar. */
  used: boolean;
  rowVersion: string;
};

export type TypesResponse = { types: BiDashboardType[] };

// ---------------------------------------------------------------- Error controlado
/** Mensaje en español apto para mostrar; `details` se mezcla en el cuerpo de la respuesta (BiErrorBody). */
export class BiDashboardError extends Error {
  constructor(message: string, readonly status: number, readonly details: Omit<BiErrorBody, "error"> = {}) {
    super(message);
    this.name = "BiDashboardError";
  }
}

// ---------------------------------------------------------------- Puertos (inyectables en pruebas)
/** Lo que la base de la compañía revela en la inspección. Nunca incluye credenciales. */
export type BiInspection = {
  /** DB_NAME() */
  databaseName: string;
  hasParametrosWeb: boolean;
  hasPowerBiColumn: boolean;
  /** COUNT(*) de parametros_web (0 si no existe la tabla). */
  parametrosRows: number;
  /** Tablas o columnas requeridas que faltan, como "tabla" o "tabla.columna" (ver ESPEC §3). */
  missingObjects: string[];
  canUpdateParametros: boolean;
  canInsertPermissions: boolean;
  /** De los códigos pedidos a inspect(), los que existen en Menu_Web. */
  existingMenuCodes: string[];
  /** Contenido actual de PowerBiTableros (null si NULL o si no hay fila/columna). */
  rawJson: string | null;
};

export type BiApplyPlan = {
  /** Huella confirmada; se compara con el JSON leído con UPDLOCK, HOLDLOCK. */
  expectedFingerprint: string;
  /** JSON final a escribir en PowerBiTableros. */
  newJson: string;
  /** usuarios.ka_nl_tercero sin repetir. Puede ser vacío. */
  userIds: number[];
  /** INF, INF2 y el código de cada tipo agregado, sin repetir. */
  menuCodes: string[];
};

export type BiApplyOutcome = { permissionsInserted: number; targets: number };

export interface BiDashboardSession {
  inspect(menuCodes: string[]): Promise<BiInspection>;
  listUsers(limit: number): Promise<UsersResponse>;
  /**
   * UNA transacción: bloquea parametros_web (UPDLOCK, HOLDLOCK), exige exactamente una fila,
   * compara la huella (→ BiDashboardError 409 {stale:true}), revalida usuarios activos con
   * ss_login_web (→ 409 {invalidUserIds}), comprueba que menuCodes existan (→ 409),
   * UPDATE PowerBiTableros, INSERT de permisos sin duplicar, relee y verifica, COMMIT.
   * Si el COMMIT no responde: CommitOutcomeUnknownError (companyDatabase.ts), sin rollback.
   */
  apply(plan: BiApplyPlan): Promise<BiApplyOutcome>;
  /** Lectura simple de PowerBiTableros; su contenido no demuestra el resultado de un COMMIT. */
  readDashboardsRaw(): Promise<string | null>;
  close(): Promise<void>;
}

export type BiDashboardOpener = (database: z.infer<typeof CompanyDatabaseSchema>) => Promise<BiDashboardSession>;

export type BiActor = { id: string; email: string; canView: boolean; canApply: boolean };
export type BiTypesActor = { id: string; email: string; canManageTypes: boolean };

export interface BiDashboardTypeStore {
  /** Todos, ordenados por sortOrder. */
  list(): Promise<BiDashboardType[]>;
  /** Valida unicidad (409) y asigna sortOrder = max+1. */
  create(input: { name: string; jsonType: string; menuCode: string }, actorId: string): Promise<BiDashboardType>;
  /** 404 si no existe; 409 si rowVersion no coincide, duplicado o jsonType cambiado en un tipo usado. */
  update(id: number, input: { name: string; jsonType: string; menuCode: string; active: boolean; rowVersion: string }, actorId: string): Promise<BiDashboardType>;
  /** ids debe contener exactamente todos los tipos (400 si no). */
  reorder(ids: number[], actorId: string): Promise<BiDashboardType[]>;
  /** Confirma en una transacción que todos siguen activos en la versión observada y fija first_used_at. */
  reserveForApply(expected: Pick<BiDashboardType, "id" | "rowVersion">[]): Promise<void>;
}

export type AuditWriter = (entry: {
  entityType: string;
  entityId: string;
  companyName?: string;
  action: string;
  performedBy: string;
  performedByEmail: string;
  metadata: Record<string, unknown>;
}) => Promise<unknown>;

export type LinkVerifier = (url: string) => Promise<LinkCheckResponse>;
