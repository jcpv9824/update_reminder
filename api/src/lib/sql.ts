import sql, { ConnectionPool, config as SqlConfig } from "mssql";
import { isIP } from "node:net";
import { configuredPortalEnvironment } from "./portalEnvironment";

const PRODUCTION_DATABASE = "PortalSAGWeb";
const QA_DATABASE = "PortalSAGWeb-TEST";
const REQUIRED_ENGINE_MAJOR = 15;
const REQUIRED_COMPATIBILITY = 150;
const REQUIRED_COLLATION = "Modern_Spanish_CI_AS";

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Falta la variable de entorno ${name}.`);
  return value;
}

function expectedDatabase(env: NodeJS.ProcessEnv): string {
  return configuredPortalEnvironment(env) === "production" ? PRODUCTION_DATABASE : QA_DATABASE;
}

function integerSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} no es válido.`);
  }
  return value;
}

function parseServer(env: NodeJS.ProcessEnv): { server: string; port: number } {
  const parts = required(env, "SQL_SERVER_HOST").split(",");
  const server = parts[0].trim();
  const hostname = /^(?=.{1,253}\.?$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i;
  if (!isIP(server) && !hostname.test(server)) {
    throw new Error("SQL_SERVER_HOST debe ser un host TCP sin instancia ni opciones adicionales.");
  }
  function tcpPort(raw: string, name: string): number {
    const port = Number(raw);
    if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
      throw new Error(`${name} requiere un puerto TCP numérico de 1 a 65535.`);
    }
    return port;
  }
  if (parts.length > 2) throw new Error("SQL_SERVER_HOST debe tener el formato host,puerto.");
  const embeddedPort = parts.length === 2 ? tcpPort(parts[1].trim(), "SQL_SERVER_HOST") : undefined;
  const separate = env.SQL_SERVER_PORT?.trim();
  const separatePort = separate ? tcpPort(separate, "SQL_SERVER_PORT") : undefined;
  if (embeddedPort !== undefined && separatePort !== undefined && embeddedPort !== separatePort) {
    throw new Error("SQL_SERVER_PORT no coincide con el puerto en SQL_SERVER_HOST.");
  }
  return { server, port: embeddedPort ?? separatePort ?? 1433 };
}

export function configuredPortalDatabase(env: NodeJS.ProcessEnv = process.env): string {
  const requiredDatabase = expectedDatabase(env);
  const database = required(env, "SQL_DATABASE");
  if (database !== requiredDatabase) {
    throw new Error(`SQL_DATABASE debe ser ${requiredDatabase} para PORTAL_SAG_ENVIRONMENT.`);
  }
  return database;
}

export function buildSqlConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SqlConfig {
  const database = configuredPortalDatabase(env);
  const { server, port } = parseServer(env);
  return {
    server,
    port,
    database,
    user: required(env, "SQL_USERNAME"),
    password: required(env, "SQL_PASSWORD"),
    connectionTimeout: integerSetting(env, "SQL_CONNECTION_TIMEOUT_MS", 15_000, 1_000, 120_000),
    requestTimeout: integerSetting(env, "SQL_REQUEST_TIMEOUT_MS", 30_000, 1_000, 900_000),
    pool: {
      max: integerSetting(env, "SQL_POOL_MAX", 10, 1, 100),
      min: 0,
      idleTimeoutMillis: integerSetting(env, "SQL_POOL_IDLE_TIMEOUT_MS", 30_000, 1_000, 300_000),
    },
    options: {
      encrypt: true,
      trustServerCertificate: false,
      enableArithAbort: true,
      appName: "PortalSAGWeb-API",
    },
  };
}

let poolPromise: Promise<ConnectionPool> | null = null;

export function getSqlPool(): Promise<ConnectionPool> {
  if (poolPromise) return poolPromise;
  const config = buildSqlConfigFromEnv();
  const pool = new sql.ConnectionPool(config);
  const current = pool.connect().then(async () => {
    await verifySqlRuntime(pool, config.database!);
    return pool;
  }).catch(async (error) => {
    if (poolPromise === current) poolPromise = null;
    try { await pool.close(); } catch { /* Preserve the connection or verification error. */ }
    throw error;
  });
  pool.on("error", () => {
    if (poolPromise === current) poolPromise = null;
  });
  poolPromise = current;
  return current;
}

async function verifySqlRuntime(pool: ConnectionPool, requiredDatabase: string): Promise<void> {
  const result = await pool.request().query<{
    major_version: number;
    compatibility_level: number;
    collation_name: string;
    database_name: string;
  }>(`
    SELECT
      CAST(SERVERPROPERTY('ProductMajorVersion') AS int) AS major_version,
      d.compatibility_level,
      d.collation_name,
      DB_NAME() AS database_name
    FROM sys.databases AS d
    WHERE d.database_id=DB_ID();
  `);
  const row = result.recordset[0];
  if (!row
      || row.major_version !== REQUIRED_ENGINE_MAJOR
      || row.compatibility_level !== REQUIRED_COMPATIBILITY
      || row.collation_name !== REQUIRED_COLLATION
      || row.database_name !== requiredDatabase) {
    throw new Error("La conexión SQL no coincide con el contrato certificado de Portal SAG Web.");
  }
}

export async function assertSqlRuntimeReady(): Promise<void> {
  const pool = await getSqlPool();
  await verifySqlRuntime(pool, expectedDatabase(process.env));
}

export async function closeSqlPool(): Promise<void> {
  const current = poolPromise;
  poolPromise = null;
  if (current) await (await current).close();
}
