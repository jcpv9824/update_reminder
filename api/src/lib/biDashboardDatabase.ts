import sql from "mssql";
import {
  BI_LIMITS,
  BiDashboardError,
  type BiDashboardOpener,
  type BiDashboardSession,
  type BiInspection,
  type BiUser,
} from "./biDashboardContract";
import { dashboardsFingerprint, formatNit } from "./biDashboardJson";
import { CommitOutcomeUnknownError, openGuardedCompanyPool, type CompanyDatabase, type GuardedPoolOptions } from "./companyDatabase";

/*
  Tableros BI — conexión real a la base de SAG Web de la compañía (ESPEC §3).

  - La conexión es la del módulo del logo (openGuardedCompanyPool): IP
    públicas, TLS validado, LOGIN7 nunca en claro, 15 s, pool de 1.
  - Solo consultas fijas y parametrizadas. Las listas (usuarios, códigos de
    menú) viajan como un parámetro XML armado con enteros o códigos ya
    validados, y se leen con nodes(): funciona con cualquier nivel de
    compatibilidad de la base del cliente (OPENJSON exige 130 o más).
  - apply: UNA transacción con XACT_ABORT ON (enlaces + permisos).
  - Nada de esto se registra, se audita ni se devuelve con credenciales.
*/

const APP_NAME = "PortalSAGWeb-TablerosBI";

/** Columnas requeridas por tabla (ESPEC §3.1). parametros_web se reporta aparte. */
const REQUIRED_OBJECTS: Record<string, string[]> = {
  usuarios_permisos_web: ["ka_nl_tercero_usuario", "MenuCode", "sc_consultar", "sc_insertar", "sc_modificar", "sc_borrar", "sc_borrar_linea", "sc_anular"],
  Menu_Web: ["MenuCode"],
  usuarios: ["ka_nl_tercero", "sc_activo", "ss_login_web", "ka_nl_usuario_perfil"],
  terceros: ["ka_nl_tercero", "sc_nombre", "n_nit", "sc_digito"],
};

const MENU_CODE = /^[A-Za-z0-9]{1,30}$/;

type Row = Record<string, unknown>;

function recordsets(result: sql.IResult<unknown>): Row[][] {
  return result.recordsets as unknown as Row[][];
}

/** <i>1</i><i>2</i>… — solo enteros positivos validados. */
function idsXml(ids: number[]): string {
  return ids.map((id) => {
    if (!Number.isSafeInteger(id) || id < 1) throw new BiDashboardError("Hay un usuario con un identificador no válido.", 400);
    return `<i>${id}</i>`;
  }).join("");
}

/** <c>INF</c><c>INF21</c>… — solo códigos alfanuméricos. */
function codesXml(codes: string[]): string {
  return codes.map((code) => {
    if (!MENU_CODE.test(code)) throw new BiDashboardError("Hay un código de menú no válido.", 400);
    return `<c>${code}</c>`;
  }).join("");
}

const INSPECT_META_SQL = `
SELECT DB_NAME() AS database_name,
  CASE WHEN OBJECT_ID(N'parametros_web', N'U') IS NULL THEN 0 ELSE 1 END AS has_parametros,
  CASE WHEN OBJECT_ID(N'parametros_web', N'U') IS NULL OR COL_LENGTH(N'parametros_web', N'PowerBiTableros') IS NULL THEN 0 ELSE 1 END AS has_column,
  CASE WHEN OBJECT_ID(N'parametros_web', N'U') IS NULL THEN 0
       ELSE ISNULL(HAS_PERMS_BY_NAME(N'parametros_web', N'OBJECT', N'UPDATE'), 0) END AS can_update,
  CASE WHEN OBJECT_ID(N'usuarios_permisos_web', N'U') IS NULL THEN 0
       ELSE ISNULL(HAS_PERMS_BY_NAME(N'usuarios_permisos_web', N'OBJECT', N'INSERT'), 0) END AS can_insert;
SELECT o.table_name,
  CASE WHEN OBJECT_ID(o.table_name, N'U') IS NULL THEN 0 ELSE 1 END AS table_exists,
  c.name AS column_name
FROM (VALUES (N'usuarios_permisos_web'), (N'Menu_Web'), (N'usuarios'), (N'terceros')) AS o(table_name)
LEFT JOIN sys.columns AS c ON c.object_id = OBJECT_ID(o.table_name, N'U');`;

const COUNT_PARAMETROS_SQL = "SELECT COUNT(*) AS row_count FROM parametros_web;";

const READ_DASHBOARDS_SQL = `
SELECT COUNT(*) AS row_count FROM parametros_web;
SELECT TOP (1) CONVERT(nvarchar(max), PowerBiTableros) AS raw FROM parametros_web;`;

const EXISTING_CODES_SQL = `
DECLARE @codeList xml = @codes;
SELECT DISTINCT m.MenuCode AS menu_code
FROM Menu_Web AS m
WHERE m.MenuCode IN (SELECT x.c.value('.', 'nvarchar(30)') FROM @codeList.nodes('/c') AS x(c));`;

const LIST_USERS_SQL = `
SELECT TOP (@limitPlusOne) u.ka_nl_tercero AS id, t.sc_nombre AS name, t.n_nit, t.sc_digito,
       LTRIM(RTRIM(u.ss_login_web)) AS email
FROM usuarios u JOIN terceros t ON t.ka_nl_tercero = u.ka_nl_tercero
WHERE u.sc_activo = 'S' AND NULLIF(LTRIM(RTRIM(u.ss_login_web)), '') IS NOT NULL
ORDER BY t.sc_nombre, u.ka_nl_tercero;`;

const LOCK_PARAMETROS_SQL = `
SELECT COUNT(*) AS row_count FROM parametros_web WITH (UPDLOCK, HOLDLOCK);
SELECT TOP (1) CONVERT(nvarchar(max), PowerBiTableros) AS raw FROM parametros_web WITH (UPDLOCK, HOLDLOCK);`;

/** Usuarios enviados que ya no cumplen §3.3 (activos, con correo web y con tercero). */
const INVALID_USERS_SQL = `
DECLARE @idList xml = @ids;
SELECT s.id
FROM (SELECT DISTINCT x.c.value('.', 'bigint') AS id FROM @idList.nodes('/i') AS x(c)) AS s
WHERE NOT EXISTS (
  SELECT 1 FROM usuarios u JOIN terceros t ON t.ka_nl_tercero = u.ka_nl_tercero
  WHERE u.ka_nl_tercero = s.id AND u.sc_activo = 'S' AND NULLIF(LTRIM(RTRIM(u.ss_login_web)), '') IS NOT NULL)
ORDER BY s.id;`;

const UPDATE_DASHBOARDS_SQL = "UPDATE parametros_web SET PowerBiTableros = @json;";

const INSERT_PERMISSIONS_SQL = `
DECLARE @idList xml = @ids;
DECLARE @codeList xml = @codes;
DECLARE @destinos TABLE (destino bigint NOT NULL PRIMARY KEY);
INSERT @destinos (destino)
SELECT DISTINCT COALESCE(NULLIF(u.ka_nl_usuario_perfil, 0), u.ka_nl_tercero)
FROM usuarios u
WHERE u.ka_nl_tercero IN (SELECT x.c.value('.', 'bigint') FROM @idList.nodes('/i') AS x(c));
INSERT usuarios_permisos_web (ka_nl_tercero_usuario, MenuCode, sc_consultar, sc_insertar, sc_modificar, sc_borrar, sc_borrar_linea, sc_anular)
SELECT d.destino, m.MenuCode, 'S', 'S', 'S', 'S', 'S', 'S'
FROM @destinos d
CROSS JOIN (SELECT DISTINCT MenuCode FROM Menu_Web
            WHERE MenuCode IN (SELECT x.c.value('.', 'nvarchar(30)') FROM @codeList.nodes('/c') AS x(c))) m
WHERE NOT EXISTS (SELECT 1 FROM usuarios_permisos_web p WITH (UPDLOCK, HOLDLOCK)
                  WHERE p.ka_nl_tercero_usuario = d.destino AND p.MenuCode = m.MenuCode);
DECLARE @inserted int = @@ROWCOUNT;
SELECT @inserted AS permissions_inserted, (SELECT COUNT(*) FROM @destinos) AS targets;`;

const REREAD_SQL = "SELECT TOP (1) CONVERT(nvarchar(max), PowerBiTableros) AS raw FROM parametros_web;";

const rowsMessage = (rows: number) => `parametros_web tiene ${rows} filas y SAG Web usa una sola. Revise la base: no se cambió nada.`;

function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

async function inspectWith(pool: sql.ConnectionPool, menuCodes: string[]): Promise<BiInspection> {
  const meta = recordsets(await pool.request().query(INSPECT_META_SQL));
  const info = meta[0]?.[0] ?? {};
  const hasParametrosWeb = Number(info.has_parametros) === 1;
  const hasPowerBiColumn = hasParametrosWeb && Number(info.has_column) === 1;

  const tables = new Map<string, { exists: boolean; columns: Set<string> }>();
  for (const row of meta[1] ?? []) {
    const name = String(row.table_name);
    const entry = tables.get(name) ?? { exists: Number(row.table_exists) === 1, columns: new Set<string>() };
    if (row.column_name !== null && row.column_name !== undefined) entry.columns.add(String(row.column_name).toLowerCase());
    tables.set(name, entry);
  }
  const missingObjects: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_OBJECTS)) {
    const entry = tables.get(table);
    if (!entry?.exists) {
      missingObjects.push(table);
      continue;
    }
    for (const column of columns) if (!entry.columns.has(column.toLowerCase())) missingObjects.push(`${table}.${column}`);
  }

  let parametrosRows = 0;
  let rawJson: string | null = null;
  if (hasPowerBiColumn) {
    const read = recordsets(await pool.request().query(READ_DASHBOARDS_SQL));
    parametrosRows = Number(read[0]?.[0]?.row_count ?? 0);
    rawJson = textOrNull(read[1]?.[0]?.raw);
  } else if (hasParametrosWeb) {
    const count = await pool.request().query(COUNT_PARAMETROS_SQL);
    parametrosRows = Number((count.recordset?.[0] as Row | undefined)?.row_count ?? 0);
  }

  let existingMenuCodes: string[] = [];
  const menuReady = tables.get("Menu_Web")?.exists && tables.get("Menu_Web")?.columns.has("menucode");
  if (menuReady && menuCodes.length > 0) {
    const request = pool.request();
    request.input("codes", sql.Xml, codesXml(menuCodes));
    const result = await request.query(EXISTING_CODES_SQL);
    const found = ((result.recordset ?? []) as Row[]).map((row) => String(row.menu_code).trim().toUpperCase());
    existingMenuCodes = menuCodes.filter((code) => found.includes(code.trim().toUpperCase()));
  }

  return {
    databaseName: String(info.database_name ?? ""),
    hasParametrosWeb,
    hasPowerBiColumn,
    parametrosRows,
    missingObjects,
    canUpdateParametros: Number(info.can_update) === 1,
    canInsertPermissions: Number(info.can_insert) === 1,
    existingMenuCodes,
    rawJson,
  };
}

async function listUsersWith(pool: sql.ConnectionPool, limit: number): Promise<{ users: BiUser[]; truncated: boolean }> {
  const capped = Math.max(1, Math.min(Math.trunc(limit), BI_LIMITS.maxUsersListed));
  const request = pool.request();
  request.input("limitPlusOne", sql.Int, capped + 1);
  const rows = ((await request.query(LIST_USERS_SQL)).recordset ?? []) as Row[];
  const users = rows.slice(0, capped).map((row) => {
    const email = String(row.email ?? "").trim();
    const name = String(row.name ?? "").trim();
    return {
      id: Number(row.id),
      name: name || email,
      nit: formatNit(row.n_nit === null || row.n_nit === undefined ? null : (typeof row.n_nit === "number" ? row.n_nit : String(row.n_nit)), textOrNull(row.sc_digito)),
      email,
    };
  });
  return { users, truncated: rows.length > capped };
}

export function createBiDashboardOpener(options: Omit<GuardedPoolOptions, "appName"> = {}): BiDashboardOpener {
  return (database) => openSession(database, options);
}

export const openBiDashboardDatabase: BiDashboardOpener = (database) => openSession(database, {});

async function openSession(database: CompanyDatabase, options: Omit<GuardedPoolOptions, "appName">): Promise<BiDashboardSession> {
  const pool = await openGuardedCompanyPool(database, { ...options, appName: APP_NAME });

  return {
    inspect: (menuCodes) => inspectWith(pool, menuCodes),

    listUsers: (limit) => listUsersWith(pool, limit),

    async apply(plan) {
      const transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
      try {
        await new sql.Request(transaction).batch("SET XACT_ABORT ON;");

        // 1) Bloquear parametros_web y comprobar la huella que la persona confirmó.
        const locked = recordsets(await new sql.Request(transaction).query(LOCK_PARAMETROS_SQL));
        const rows = Number(locked[0]?.[0]?.row_count ?? 0);
        if (rows !== 1) throw new BiDashboardError(rowsMessage(rows), 409);
        const currentRaw = textOrNull(locked[1]?.[0]?.raw);
        if (dashboardsFingerprint(currentRaw) !== plan.expectedFingerprint) {
          throw new BiDashboardError("La lista de tableros de la base cambió desde que la revisó. No se cambió nada: pruebe la conexión de nuevo.", 409, { stale: true });
        }

        // 2) Usuarios: siguen activos y con correo.
        if (plan.userIds.length > 0) {
          const request = new sql.Request(transaction);
          request.input("ids", sql.Xml, idsXml(plan.userIds));
          const invalid = ((await request.query(INVALID_USERS_SQL)).recordset ?? []) as Row[];
          if (invalid.length > 0) {
            const invalidUserIds = invalid.map((row) => Number(row.id));
            throw new BiDashboardError(`${invalidUserIds.length} usuario(s) ya no están activos o no tienen correo. Vuelva a cargar la lista.`, 409, { invalidUserIds });
          }
        }

        // 3) Códigos de menú.
        const codesRequest = new sql.Request(transaction);
        codesRequest.input("codes", sql.Xml, codesXml(plan.menuCodes));
        const found = (((await codesRequest.query(EXISTING_CODES_SQL)).recordset ?? []) as Row[]).map((row) => String(row.menu_code).trim().toUpperCase());
        const missingCode = plan.menuCodes.find((code) => !found.includes(code.trim().toUpperCase()));
        if (missingCode) throw new BiDashboardError(`Falta la opción de menú ${missingCode} en esa base. No se cambió nada.`, 409);

        // 4) Lista de tableros: exactamente una fila.
        const update = new sql.Request(transaction);
        update.input("json", sql.NVarChar(sql.MAX), plan.newJson);
        const updated = await update.query(UPDATE_DASHBOARDS_SQL);
        const affected = updated.rowsAffected?.[0] ?? 0;
        if (affected !== 1) throw new BiDashboardError(rowsMessage(affected), 409);

        // 5) Permisos sin duplicar (al perfil si el usuario usa uno).
        let outcome = { permissionsInserted: 0, targets: 0 };
        if (plan.userIds.length > 0) {
          const insert = new sql.Request(transaction);
          insert.input("ids", sql.Xml, idsXml(plan.userIds));
          insert.input("codes", sql.Xml, codesXml(plan.menuCodes));
          const sets = recordsets(await insert.query(INSERT_PERMISSIONS_SQL));
          const summary = sets[sets.length - 1]?.[0] ?? {};
          outcome = { permissionsInserted: Number(summary.permissions_inserted ?? 0), targets: Number(summary.targets ?? 0) };
        }

        // 6) Verificar dentro de la misma transacción, ANTES de confirmar.
        const reread = await new sql.Request(transaction).query(REREAD_SQL);
        if (textOrNull((reread.recordset?.[0] as Row | undefined)?.raw) !== plan.newJson) {
          throw new BiDashboardError("La base de datos no conservó la lista de tableros. No se cambió nada.", 502);
        }

        // 7) Confirmar. Si no responde, no se supone nada (ni se revierte).
        try {
          await transaction.commit();
        } catch {
          throw new CommitOutcomeUnknownError();
        }
        return outcome;
      } catch (error) {
        if (!(error instanceof CommitOutcomeUnknownError)) await transaction.rollback().catch(() => undefined);
        throw error;
      }
    },

    async readDashboardsRaw() {
      const result = await pool.request().query(REREAD_SQL);
      return textOrNull((result.recordset?.[0] as Row | undefined)?.raw);
    },

    async close() {
      await pool.close().catch(() => undefined);
    },
  };
}
