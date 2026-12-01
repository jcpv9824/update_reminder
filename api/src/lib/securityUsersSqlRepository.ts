import sql from "mssql";
import { getSqlPool } from "./sql";
import type { PageResult } from "./pagination";
import type { UserArea, UserRecord } from "../types/models";
import { AREA_CODES, type AreaCode } from "./whatsNewModel";

type PublicUserRecord = UserRecord & { businessAreas?: AreaCode[] };
const LEGACY_BUSINESS_AREA: Record<UserArea, AreaCode> = {
  support: "soporte", development: "desarrollo", administrative: "administrativa", sales: "ventas",
};
type UserRow = {
  source_id: string;
  display_name: string;
  email: string;
  active: boolean;
  area: UserArea | null;
  password_updated_at: Date | null;
  password_expires_at: Date | null;
  must_change_password: boolean;
  last_login_at: Date | null;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string;
  roles_json: string | null;
  business_areas_json?: string | null;
  total_count: number;
};

function parseValues(value: string | null): string[] {
  if (!value) return [];
  try { return (JSON.parse(value) as { value: string }[]).map((entry) => entry.value); } catch { return []; }
}

const iso = (value: Date | null): string | null => value ? value.toISOString() : null;

export function mapSqlPublicUser(row: UserRow): PublicUserRecord {
  const businessAreas = row.business_areas_json === undefined ? undefined : parseValues(row.business_areas_json)
    .filter((area): area is AreaCode => AREA_CODES.some((code) => code === area));
  return {
    id: row.source_id,
    displayName: row.display_name,
    email: row.email,
    roles: parseValues(row.roles_json),
    active: row.active,
    area: row.area ?? null,
    ...(businessAreas === undefined ? {} : { businessAreas: businessAreas.length || !row.area
      ? businessAreas : [LEGACY_BUSINESS_AREA[row.area]] }),
    passwordUpdatedAt: iso(row.password_updated_at),
    passwordExpiresAt: iso(row.password_expires_at),
    mustChangePassword: row.must_change_password,
    lastLoginAt: iso(row.last_login_at),
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by,
    updatedAt: row.updated_at.toISOString(),
    updatedBy: row.updated_by,
  };
}

export async function readSqlPublicUsers(
  pagination: { enabled: boolean; page: number; pageSize: number },
  includeBusinessAreas = false,
): Promise<PublicUserRecord[] | PageResult<PublicUserRecord>> {
  const pool = await getSqlPool();
  const request = pool.request();
  if (pagination.enabled) {
    request.input("offset", sql.Int, (pagination.page - 1) * pagination.pageSize);
    request.input("pageSize", sql.Int, pagination.pageSize);
  }
  const result = await request.query<UserRow>(`
    SELECT ${pagination.enabled ? "COUNT_BIG(*) OVER() AS total_count," : "TOP (500) 0 AS total_count,"}
      users.source_id,users.display_name,users.email,users.active,users.area,users.password_updated_at,
      users.password_expires_at,users.must_change_password,users.last_login_at,
      users.created_at,users.created_by,users.updated_at,users.updated_by,
      COALESCE((SELECT user_role.role_id AS value FROM security.user_roles user_role
        WHERE user_role.user_key=users.user_key ORDER BY user_role.role_id FOR JSON PATH),N'[]') AS roles_json
      ${includeBusinessAreas ? `,COALESCE((SELECT a.area_code AS value FROM security.user_business_areas a
        WHERE a.user_key=users.user_key ORDER BY a.area_code FOR JSON PATH),N'[]') AS business_areas_json` : ""}
    FROM security.users users
    ORDER BY users.display_name,users.email_normalized,users.user_key
    ${pagination.enabled ? "OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY" : ""};
  `);
  const items = result.recordset.map(mapSqlPublicUser);
  if (!pagination.enabled) return items;
  return { items, page: pagination.page, pageSize: pagination.pageSize, total: Number(result.recordset[0]?.total_count ?? 0) };
}
