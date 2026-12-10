import { api } from "../../api/client";
import {
  BI_ROUTES,
  type ApplyRequest,
  type ApplyResponse,
  type BiDashboardType,
  type BiDatabase,
  type DatabaseCheckResponse,
  type LinkCheckResponse,
  type TypeCreateInput,
  type TypeUpdateInput,
  type TypesResponse,
  type UsersResponse,
} from "./types";

/* Cliente HTTP de Tableros BI. La contraseña viaja solo en el cuerpo, nunca en la URL. */

export const tablerosBiApi = {
  checkDatabase: (database: BiDatabase) => api.post<DatabaseCheckResponse>(BI_ROUTES.databaseCheck, { database }),
  users: (database: BiDatabase) => api.post<UsersResponse>(BI_ROUTES.users, { database }),
  checkLink: (url: string) => api.post<LinkCheckResponse>(BI_ROUTES.linkCheck, { url }),
  apply: (body: ApplyRequest) => api.post<ApplyResponse>(BI_ROUTES.apply, body),
};

export const tiposTableroBiApi = {
  list: () => api.get<TypesResponse>(BI_ROUTES.types),
  create: (input: TypeCreateInput) => api.post<BiDashboardType>(BI_ROUTES.types, input),
  update: (id: number, input: TypeUpdateInput) => api.patch<BiDashboardType>(BI_ROUTES.typeById(id), input),
  reorder: (ids: number[]) => api.put<TypesResponse>(BI_ROUTES.typesOrder, { ids }),
};
