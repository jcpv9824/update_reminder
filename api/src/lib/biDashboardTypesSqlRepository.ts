import sql from "mssql";
import { BiDashboardError, type BiDashboardType, type BiDashboardTypeStore } from "./biDashboardContract";
import { getSqlPool } from "./sql";
import { runSqlTransaction } from "./sqlTransaction";

/*
  implementation.bi_dashboard_types. Solo SQL fijo y
  parametrizado. Unicidad (json_type CI_AI, menu_code), rowversion y «tipo
  usado» se comprueban dentro de la transacción con UPDLOCK, HOLDLOCK; los
  índices únicos de la tabla siguen siendo la última palabra.
*/

export const TYPE_STORE_MESSAGES = {
  duplicate: "Ya existe un tipo con ese texto en la lista o ese código de menú.",
  used: "Este tipo ya se usó: el texto en la lista no se puede cambiar porque SAG Web dejaría de encontrar los tableros ya escritos.",
  stale: "Otra persona cambió este tipo. Recargue la página.",
  notFound: "No se encontró el tipo.",
  order: "La lista de tipos cambió. Recargue la página.",
  unavailable: "Algún tipo de tablero ya no está disponible. Recargue la página y revise los tableros.",
} as const;

type Db = sql.ConnectionPool | sql.Transaction;
type Params = Record<string, { type: sql.ISqlType | (() => sql.ISqlType); value: unknown }>;

export type BiDashboardTypeSqlDependencies = {
  getDb: typeof getSqlPool;
  transaction: typeof runSqlTransaction;
};

const COLUMNS = "t.id,t.name,t.json_type,t.menu_code,t.sort_order,t.active,t.first_used_at,t.row_version";
const ACTOR_KEY = "(SELECT user_key FROM security.users WHERE source_id=@actor AND active=1)";

async function query<T = Record<string, unknown>>(db: Db, statement: string, params: Params = {}): Promise<T[]> {
  const request = db instanceof sql.Transaction ? new sql.Request(db) : new sql.Request(db);
  for (const [name, { type, value }] of Object.entries(params)) request.input(name, type, value);
  return ((await request.query<T>(statement)).recordset ?? []) as T[];
}

function mapRow(row: Record<string, unknown>): BiDashboardType {
  return {
    id: Number(row.id),
    name: String(row.name),
    jsonType: String(row.json_type),
    menuCode: String(row.menu_code).trim(),
    sortOrder: Number(row.sort_order),
    active: Boolean(row.active),
    used: row.first_used_at !== null && row.first_used_at !== undefined,
    rowVersion: Buffer.from(row.row_version as Buffer).toString("base64"),
  };
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { number?: number; originalError?: { info?: { number?: number } } };
  const number = candidate?.number ?? candidate?.originalError?.info?.number;
  return number === 2627 || number === 2601;
}

async function listAll(db: Db): Promise<BiDashboardType[]> {
  const rows = await query(db, `SELECT ${COLUMNS} FROM implementation.bi_dashboard_types t ORDER BY t.sort_order,t.id;`);
  return rows.map(mapRow);
}

async function assertUnique(db: Db, jsonType: string, menuCode: string, exceptId: number | null): Promise<void> {
  const rows = await query(db, `SELECT TOP (1) t.id FROM implementation.bi_dashboard_types t WITH (UPDLOCK,HOLDLOCK)
    WHERE (t.json_type=@jsonType OR t.menu_code=@menuCode) AND (@exceptId IS NULL OR t.id<>@exceptId);`, {
    jsonType: { type: sql.NVarChar(50), value: jsonType },
    menuCode: { type: sql.VarChar(30), value: menuCode },
    exceptId: { type: sql.Int, value: exceptId },
  });
  if (rows.length > 0) throw new BiDashboardError(TYPE_STORE_MESSAGES.duplicate, 409);
}

const idsJson = (ids: number[]) => JSON.stringify(ids.map((id) => Math.trunc(id)));

export function createBiDashboardTypeSqlStore(overrides: Partial<BiDashboardTypeSqlDependencies> = {}): BiDashboardTypeStore {
  const deps: BiDashboardTypeSqlDependencies = { getDb: getSqlPool, transaction: runSqlTransaction, ...overrides };

  const inTransaction = async <T>(work: (db: sql.Transaction) => Promise<T>): Promise<T> => {
    try {
      return await deps.transaction(work);
    } catch (error) {
      if (isUniqueViolation(error)) throw new BiDashboardError(TYPE_STORE_MESSAGES.duplicate, 409);
      throw error;
    }
  };

  return {
    async list() {
      return listAll(await deps.getDb());
    },

    async create(input, actorId) {
      return inTransaction(async (db) => {
        await assertUnique(db, input.jsonType, input.menuCode, null);
        const [row] = await query(db, `
DECLARE @next int=(SELECT ISNULL(MAX(sort_order),0)+1 FROM implementation.bi_dashboard_types WITH (UPDLOCK,HOLDLOCK));
INSERT implementation.bi_dashboard_types(name,json_type,menu_code,sort_order,active,created_by,updated_by)
OUTPUT inserted.id,inserted.name,inserted.json_type,inserted.menu_code,inserted.sort_order,inserted.active,inserted.first_used_at,inserted.row_version
VALUES(@name,@jsonType,@menuCode,@next,1,${ACTOR_KEY},${ACTOR_KEY});`, {
          name: { type: sql.NVarChar(80), value: input.name },
          jsonType: { type: sql.NVarChar(50), value: input.jsonType },
          menuCode: { type: sql.VarChar(30), value: input.menuCode },
          actor: { type: sql.NVarChar(200), value: actorId },
        });
        return mapRow(row);
      });
    },

    async update(id, input, actorId) {
      return inTransaction(async (db) => {
        const [current] = await query(db, `SELECT ${COLUMNS} FROM implementation.bi_dashboard_types t WITH (UPDLOCK,HOLDLOCK) WHERE t.id=@id;`, {
          id: { type: sql.Int, value: id },
        });
        if (!current) throw new BiDashboardError(TYPE_STORE_MESSAGES.notFound, 404);
        const existing = mapRow(current);
        if (existing.rowVersion !== input.rowVersion) throw new BiDashboardError(TYPE_STORE_MESSAGES.stale, 409);
        // Comparación exacta: SAG Web busca el texto tal como quedó escrito en la lista.
        if (existing.used && existing.jsonType !== input.jsonType) throw new BiDashboardError(TYPE_STORE_MESSAGES.used, 409);
        await assertUnique(db, input.jsonType, input.menuCode, id);
        const [row] = await query(db, `
UPDATE t SET name=@name,json_type=@jsonType,menu_code=@menuCode,active=@active,updated_by=${ACTOR_KEY},updated_at=SYSUTCDATETIME()
OUTPUT inserted.id,inserted.name,inserted.json_type,inserted.menu_code,inserted.sort_order,inserted.active,inserted.first_used_at,inserted.row_version
FROM implementation.bi_dashboard_types t WHERE t.id=@id AND t.row_version=@rowVersion;`, {
          id: { type: sql.Int, value: id },
          name: { type: sql.NVarChar(80), value: input.name },
          jsonType: { type: sql.NVarChar(50), value: input.jsonType },
          menuCode: { type: sql.VarChar(30), value: input.menuCode },
          active: { type: sql.Bit, value: input.active },
          rowVersion: { type: sql.VarBinary(8), value: Buffer.from(input.rowVersion, "base64") },
          actor: { type: sql.NVarChar(200), value: actorId },
        });
        if (!row) throw new BiDashboardError(TYPE_STORE_MESSAGES.stale, 409);
        return mapRow(row);
      });
    },

    async reorder(ids, actorId) {
      return inTransaction(async (db) => {
        const rows = await query<{ id: number }>(db, "SELECT t.id FROM implementation.bi_dashboard_types t WITH (UPDLOCK,HOLDLOCK);");
        const existing = rows.map((row) => Number(row.id)).sort((a, b) => a - b);
        const sent = [...ids].sort((a, b) => a - b);
        if (sent.length !== existing.length || sent.some((id, index) => id !== existing[index])) {
          throw new BiDashboardError(TYPE_STORE_MESSAGES.order, 400);
        }
        await query(db, `
UPDATE t SET sort_order=CONVERT(int,j.[key])+1,updated_by=${ACTOR_KEY},updated_at=SYSUTCDATETIME()
FROM implementation.bi_dashboard_types t JOIN OPENJSON(@ids) j ON t.id=CONVERT(int,j.[value])
WHERE t.sort_order<>CONVERT(int,j.[key])+1;`, {
          ids: { type: sql.NVarChar(sql.MAX), value: idsJson(ids) },
          actor: { type: sql.NVarChar(200), value: actorId },
        });
        return listAll(db);
      });
    },

    async reserveForApply(expected) {
      if (expected.length === 0) return;
      const ids = { type: sql.NVarChar(sql.MAX), value: idsJson(expected.map(({ id }) => id)) };
      const versions = {
        type: sql.NVarChar(sql.MAX),
        value: JSON.stringify(expected.map(({ id, rowVersion }) => ({
          id, versionHex: Buffer.from(rowVersion, "base64").toString("hex"),
        }))),
      };
      await inTransaction(async (db) => {
        // Same lock as update/reorder: validate the entire snapshot before freezing any selected type.
        const matched = await query<{ id: number }>(db, `
SELECT t.id FROM implementation.bi_dashboard_types t WITH (UPDLOCK,HOLDLOCK)
JOIN OPENJSON(@versions) WITH (id int,versionHex varchar(16)) j ON j.id=t.id
WHERE t.active=1 AND t.row_version=CONVERT(binary(8),j.versionHex,2);`, { versions });
        const currentIds = new Set(matched.map(({ id }) => id));
        const unavailableTypeIds = expected.filter(({ id }) => !currentIds.has(id)).map(({ id }) => id);
        if (unavailableTypeIds.length > 0) {
          throw new BiDashboardError(TYPE_STORE_MESSAGES.unavailable, 409, { stage: "validation", unavailableTypeIds });
        }
        await query(db, `
UPDATE t SET first_used_at=SYSUTCDATETIME()
FROM implementation.bi_dashboard_types t
WHERE t.first_used_at IS NULL AND t.id IN (SELECT CONVERT(int,j.[value]) FROM OPENJSON(@ids) j);`, { ids });
      });
    },
  };
}
