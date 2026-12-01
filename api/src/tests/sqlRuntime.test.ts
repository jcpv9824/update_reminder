import { afterEach, describe, expect, it, vi } from "vitest";
import { getDataBackend, sqlReadsEnabled, sqlSecurityRuntimeEnabled, sqlWritesEnabled } from "../lib/dataBackend";
import { buildSqlConfigFromEnv, closeSqlPool, getSqlPool } from "../lib/sql";

const driver = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn(), close: vi.fn() }));
vi.mock("mssql", () => ({
  default: {
    ConnectionPool: class {
      on() {}
      async connect() {
        driver.connect();
        return this;
      }
      close = driver.close;
      request = () => ({ query: driver.query });
    },
  },
}));

const validEnv: NodeJS.ProcessEnv = {
  PORTAL_SAG_ENVIRONMENT: "production",
  SQL_SERVER_HOST: "data14.sagerp.co,54103",
  SQL_DATABASE: "PortalSAGWeb",
  SQL_USERNAME: "portal_runtime",
  SQL_PASSWORD: "test-only-password",
};

afterEach(async () => {
  await closeSqlPool();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("SQL runtime configuration", () => {
  it("enforces strict TLS and parses the certified TCP endpoint", () => {
    const config = buildSqlConfigFromEnv(validEnv);
    expect(config).toMatchObject({
      server: "data14.sagerp.co",
      port: 54103,
      database: "PortalSAGWeb",
      options: {
        encrypt: true,
        trustServerCertificate: false,
        enableArithAbort: true,
      },
      pool: { max: 10, min: 0 },
    });
  });

  it("rejects a wrong database, named instance or malformed pool settings", () => {
    expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_DATABASE: "master" }))
      .toThrow(/PortalSAGWeb/);
    expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_SERVER_HOST: "host\\instance" }))
      .toThrow(/host TCP/);
    expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_POOL_MAX: "0" }))
      .toThrow(/SQL_POOL_MAX/);
  });

  it("allows only the reviewed QA database behind an explicit environment gate", () => {
    const config = buildSqlConfigFromEnv({
      ...validEnv,
      PORTAL_SAG_ENVIRONMENT: "qa",
      SQL_DATABASE: "PortalSAGWeb-TEST",
    });
    expect(config.database).toBe("PortalSAGWeb-TEST");
    expect(() => buildSqlConfigFromEnv({
      ...validEnv,
      PORTAL_SAG_ENVIRONMENT: "qa",
    })).toThrow(/PortalSAGWeb-TEST/);
    expect(() => buildSqlConfigFromEnv({
      ...validEnv,
      PORTAL_SAG_ENVIRONMENT: "staging",
    })).toThrow(/production o qa/);
  });

  it("does not infer production when the environment is missing", () => {
    expect(() => buildSqlConfigFromEnv({ ...validEnv, PORTAL_SAG_ENVIRONMENT: undefined }))
      .toThrow(/PORTAL_SAG_ENVIRONMENT.*production o qa/);
  });

  it("rejects an absent environment at startup without opening a SQL connection", async () => {
    vi.resetModules();
    for (const [key, value] of Object.entries(validEnv)) vi.stubEnv(key, value);
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", undefined);
    await expect(import("../lib/registerPortalEnvironment")).rejects.toThrow(/PORTAL_SAG_ENVIRONMENT/);
    expect(driver.connect).not.toHaveBeenCalled();
  });

  it.each(["sql.example.test,", "sql.example.test,14/text", "sql.example.test,1433,1434", "sql.example.test,0", "sql.example.test,65536", "https://sql.example.test,1433", "sql.example.test:1433"])(
    "rejects an invalid single-field server specification (%s)",
    (SQL_SERVER_HOST) => expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_SERVER_HOST }))
      .toThrow(/SQL_SERVER_HOST/),
  );

  it("supports an explicit split TCP port without allowing conflicting or nondecimal settings", () => {
    expect(buildSqlConfigFromEnv({ ...validEnv, SQL_SERVER_HOST: "sql.example.test", SQL_SERVER_PORT: "5432" }).port).toBe(5432);
    expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_SERVER_PORT: "1433" })).toThrow(/SQL_SERVER_PORT/);
    expect(() => buildSqlConfigFromEnv({ ...validEnv, SQL_SERVER_HOST: "sql.example.test", SQL_SERVER_PORT: "1e3" })).toThrow(/SQL_SERVER_PORT/);
  });

  it("never returns a QA pool connected to the wrong database and closes it", async () => {
    for (const [key, value] of Object.entries({ ...validEnv, PORTAL_SAG_ENVIRONMENT: "qa", SQL_DATABASE: "PortalSAGWeb-TEST" })) vi.stubEnv(key, value);
    const serverInfo = { major_version: 15, compatibility_level: 150, collation_name: "Modern_Spanish_CI_AS" };
    driver.query.mockResolvedValueOnce({ recordset: [{ ...serverInfo, database_name: "PortalSAGWeb" }] })
      .mockResolvedValueOnce({ recordset: [{ ...serverInfo, database_name: "PortalSAGWeb-TEST" }] });
    await expect(getSqlPool()).rejects.toThrow(/contrato certificado/);
    expect(driver.close).toHaveBeenCalledTimes(1);
    await expect(getSqlPool()).resolves.toBeDefined();
    expect(driver.connect).toHaveBeenCalledTimes(2);
    expect(driver.query.mock.calls[0][0]).toContain("DB_NAME()");
  });
});

describe("data backend gate", () => {
  it("fails closed when the backend is not explicitly configured", () => {
    expect(() => getDataBackend({})).toThrow(/Falta DATA_BACKEND/);
    expect(() => sqlReadsEnabled({})).toThrow(/Falta DATA_BACKEND/);
    expect(() => sqlWritesEnabled({})).toThrow(/Falta DATA_BACKEND/);
  });

  it("enables reads and writes only for the SQL backend", () => {
    expect(() => sqlReadsEnabled({ DATA_BACKEND: "legacy" })).toThrow(/debe ser sql/);
    expect(() => sqlWritesEnabled({ DATA_BACKEND: "legacy" })).toThrow(/debe ser sql/);
    expect(sqlReadsEnabled({ DATA_BACKEND: "sql" })).toBe(true);
    expect(sqlWritesEnabled({ DATA_BACKEND: "sql" })).toBe(true);
    expect(() => sqlSecurityRuntimeEnabled({ DATA_BACKEND: "sql" })).toThrow(/SQL_SECURITY_RUNTIME_ENABLED/);
    expect(sqlSecurityRuntimeEnabled({ DATA_BACKEND: "sql", SQL_SECURITY_RUNTIME_ENABLED: "true" })).toBe(true);
  });

  it("rejects unknown backend modes", () => {
    expect(() => getDataBackend({ DATA_BACKEND: "automatic" })).toThrow(/DATA_BACKEND/);
  });

  it("rejects retired backend modes", () => {
    expect(() => getDataBackend({ DATA_BACKEND: "dual-read" })).toThrow(/debe ser sql/);
    expect(() => getDataBackend({ DATA_BACKEND: "cosmos" })).toThrow(/debe ser sql/);
  });
});
