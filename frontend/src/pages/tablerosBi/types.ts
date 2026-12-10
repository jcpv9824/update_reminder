/*
  Tipos de Tableros BI copiados del contrato congelado del API
  (api/src/lib/biDashboardContract.ts). Si el contrato cambia, actualizar aquí.
*/

export const BI_PERMISSIONS = {
  view: "implementation.bi_dashboards.view",
  apply: "implementation.bi_dashboards.apply",
  typesView: "configuration.bi_dashboard_types.view",
} as const;

/** Rutas del API (sin el prefijo /api, que agrega el cliente). */
export const BI_ROUTES = {
  databaseCheck: "/implementation/bi-dashboards/database/check",
  users: "/implementation/bi-dashboards/users",
  linkCheck: "/implementation/bi-dashboards/link/check",
  apply: "/implementation/bi-dashboards/apply",
  wizardTypes: "/implementation/bi-dashboards/types",
  types: "/configuration/bi-dashboard-types",
  typeById: (id: number) => `/configuration/bi-dashboard-types/${id}`,
  typesOrder: "/configuration/bi-dashboard-types/order",
} as const;

export const BI_LIMITS = {
  maxUsersListed: 5000,
  maxUrlLength: 2000,
  maxTypeNameLength: 80,
  maxJsonTypeLength: 50,
  menuCodePattern: /^INF\d{1,6}$/,
  containerMenuCodes: ["INF", "INF2"] as const,
} as const;

/** CompanyDatabaseSchema: la contraseña solo vive en el estado de la página. */
export type BiDatabase = { server: string; databaseName: string; username: string; password: string };

export type CheckStatus = "ok" | "warn" | "error";
export type DatabaseCheck = { key: string; status: CheckStatus; message: string };
export type ExistingDashboard = { id: number; tipo: string; url: string };

export type WizardType = {
  id: number;
  name: string;
  jsonType: string;
  menuCode: string;
  sortOrder: number;
  available: boolean;
};

export type DatabaseCheckResponse = {
  databaseName: string;
  checks: DatabaseCheck[];
  blocking: boolean;
  dashboards: ExistingDashboard[];
  fingerprint: string;
  types: WizardType[];
};

export type BiUser = { id: number; name: string; nit: string; email: string };
export type UsersResponse = { users: BiUser[]; truncated: boolean };

export type LinkCheckResponse = {
  normalizedUrl: string;
  formatOk: boolean;
  message?: string;
  reportName?: string;
  reachable: true | false | "unknown";
};

export type DashboardAction = "added" | "replaced";

export type ApplyRequest = {
  database: BiDatabase;
  dashboards: Array<{ typeId: number; url: string }>;
  userIds: number[];
  confirmationToken: string;
};

export type ApplyResponse = {
  databaseName: string;
  databaseChanged: true;
  dashboards: Array<{ tipo: string; action: DashboardAction }>;
  orderBefore: string[];
  orderAfter: string[];
  permissionsInserted: number;
  usersAffected: number;
  auditRecorded: boolean;
};

export type BiErrorBody = {
  error: string;
  stage?: "validation" | "audit" | "database" | "confirmation" | "commit";
  databaseChanged?: false | "unknown";
  stale?: boolean;
  invalidUserIds?: number[];
  unavailableTypeIds?: number[];
};

export type BiDashboardType = {
  id: number;
  name: string;
  jsonType: string;
  menuCode: string;
  sortOrder: number;
  active: boolean;
  used: boolean;
  rowVersion: string;
};

export type TypesResponse = { types: BiDashboardType[] };

export type TypeCreateInput = { name: string; jsonType: string; menuCode: string };
export type TypeUpdateInput = TypeCreateInput & { active: boolean; rowVersion: string };
