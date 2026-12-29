import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../../migration/sql/${file}`, import.meta.url), "utf8");
const filename = "094_catalog_erp_identity_index.sql";
const migration = read(filename);
const baseline = read("065_catalog_erp_owner_publisher.sql");
const hash = (text: string) => createHash("sha256").update(text, "utf16le").digest("hex").toUpperCase();

function literal(sql: string, prefix: string) {
  const value = sql.slice(sql.indexOf(prefix) + prefix.length).match(/^N'((?:[^']|'')*)';/);
  if (!value) throw new Error(`Missing SQL literal ${prefix}`);
  return value[1].replaceAll("''", "'");
}

describe("ERP SQL 094", () => {
  it("pins 065 and changes only reconciliation and the post-seal index call", () => {
    expect(read("MANIFEST.sha256")).toContain(`${createHash("sha256").update(migration).digest("hex")}  ${filename}`);
    const dispatch = literal(baseline, "EXEC sys.sp_executesql ");
    const fragment = (name: string) => literal(migration, `DECLARE @${name} nvarchar(max)=`);
    const oldMatch = fragment("oldMatch");
    const oldSeal = fragment("oldSeal");
    expect(dispatch.split(oldMatch)).toHaveLength(2);
    expect(dispatch.split(oldSeal)).toHaveLength(2);
    expect(migration).toContain(`@baseline binary(32)=0x${hash(dispatch)}`);
    const patched = dispatch.replace(oldMatch, fragment("newMatch")).replace(oldSeal, fragment("newSeal"));
    expect(migration).toContain(`@patched binary(32)=0x${hash(patched)}`);
    expect(fragment("newSeal")).toBe(`${oldSeal}\n        EXEC settings.index_catalog_erp_sealed_revision @revisionKey=@revisionKey;`);
    expect(patched.indexOf("EXEC settings.index_catalog_erp_sealed_revision")).toBeLessThan(patched.indexOf("DECLARE @headStatus"));
    expect(patched.indexOf("COMMIT TRANSACTION")).toBeGreaterThan(patched.indexOf("UPDATE settings.catalog_source_refresh_jobs SET job_status"));
    expect(patched).toContain("IF XACT_STATE()<>0 ROLLBACK TRANSACTION;");
    expect(migration).not.toMatch(/\b(?:GRANT|REVOKE|ALTER ROLE|DROP TABLE|CREATE INDEX)\b/i);
    expect(migration.match(/DENY SELECT,INSERT,UPDATE,DELETE ON OBJECT::core\.catalog_erp_/g)).toHaveLength(3);
    expect(migration).toContain("SET LOCK_TIMEOUT 5000");
  });

  it("uses only sealed uncovered revisions, retains extrema and tracks the last appearance before checking the token", () => {
    const match = literal(migration, "DECLARE @newMatch nvarchar(max)=");
    const helper = literal(migration, "DECLARE @helperSql nvarchar(max)=");
    expect(match).toContain("r.match_key_version=@matchKeyVersion AND r.sealed_at IS NOT NULL");
    expect(match).toContain("NOT EXISTS(SELECT 1 FROM core.catalog_erp_indexed_revisions done");
    expect(match).toContain("MIN(min_customer),MAX(max_customer)");
    expect(match).toContain("min_customer<>max_customer");
    expect(match).toContain("ORDER BY revision_key DESC");
    expect(match).toContain("h.position=1 AND h.has_token=0");
    expect(match).not.toMatch(/verified_until|source_state|revision_heads/);
    expect(helper).toContain("APPLOCK_MODE(N'public',N'portal-sag:catalog-customer-publication:'+@environment");
    expect(helper).toContain("m.revision_key<@revisionKey");
    expect(helper).toContain("t.min_customer<m.min_customer");
    expect(helper).toContain("t.max_customer>m.max_customer");
    expect(helper.indexOf("INSERT core.catalog_erp_indexed_revisions")).toBeGreaterThan(helper.indexOf("INSERT core.catalog_erp_record_index"));
  });
});

type Row = { id: number; token: string | null; customer: number };
type Revision = {
  key: number; source: string; environment: string; binding: number; profile: number; version: number;
  sealed: boolean; rows: Row[];
};
const scope = { source: "a", environment: "qa", binding: 1, profile: 1, version: 1, sealed: true };
const row = (id: number, token: string | null, customer: number): Row => ({ id, token, customer });
const revision = (key: number, rows: Row[], overrides: Partial<Revision> = {}): Revision =>
  ({ ...scope, key, rows, ...overrides });
const history = [
  revision(1, [row(1, "CO:NIT:A", 10), row(2, null, 20), row(3, null, 30), row(4, null, 40)]),
  revision(2, [row(1, "CO:NIT:B", 11), row(3, "CO:NIT:C", 31), row(4, null, 41)]),
  revision(3, [], { source: "a" }),
  revision(4, [row(1, "CO:NIT:A", 10), row(9, "CO:NIT:C", 99)], { source: "retired" }),
  revision(5, [row(1, "CO:NIT:A", 55), row(2, null, 55)], { version: 2 }),
  revision(6, [row(1, "CO:NIT:A", 66), row(2, null, 66)], { environment: "production" }),
  revision(7, [row(1, "CO:NIT:A", 77), row(2, null, 77)], { sealed: false }),
  revision(8, [row(2, null, 88)], { binding: 2 }),
  revision(9, [row(2, null, 99)], { profile: 2 }),
  revision(10, [row(5, "CO:CC:A", 100), row(6, "CO:NIT:D", 101), row(7, "CO:NIT:D", 102)]),
];
const queries = [
  row(1, "CO:NIT:A", 0), row(90, "CO:NIT:A", 0), row(1, "CO:NIT:B", 0),
  row(3, "CO:NIT:C", 0), row(6, "CO:NIT:D", 0), row(5, "CO:CC:A", 0), row(6, "CO:NIT:Z", 0),
  row(2, null, 0), row(3, null, 0), row(4, null, 0), row(5, null, 0), row(99, null, 0),
];
const eligible = (r: Revision) => r.sealed && r.environment === scope.environment && r.version === scope.version;
const sameSource = (r: Revision) => r.source === scope.source && r.binding === scope.binding && r.profile === scope.profile;
const resolve = (min: number, max: number) => min === Infinity ? null : min === max ? min : "ambiguous";

// Synthetic oracle for the original 065 history scan, independent of the index.
function scan(query: Row) {
  if (query.token !== null) {
    const keys = history.filter(eligible).flatMap(r => r.rows.filter(v => v.token === query.token).map(v => v.customer));
    return resolve(Math.min(...keys), Math.max(...keys));
  }
  const latest = history.filter(r => eligible(r) && sameSource(r)).reverse()
    .flatMap(r => r.rows).find(v => v.id === query.id);
  return latest?.token === null ? latest.customer : null;
}

// Model the two projections and the coverage marker without connecting to SQL.
function indexed(order: number[]) {
  const tokens = new Map<string, [number, number]>();
  const records = new Map<number, { key: number; value: Row }>();
  const covered = new Set<number>();
  function project(r: Revision) {
    if (!eligible(r) || covered.has(r.key)) return;
    for (const value of r.rows) {
      if (value.token !== null) {
        const [min, max] = tokens.get(value.token) ?? [Infinity, -Infinity];
        tokens.set(value.token, [Math.min(min, value.customer), Math.max(max, value.customer)]);
      }
      if (sameSource(r) && (records.get(value.id)?.key ?? 0) < r.key) records.set(value.id, { key: r.key, value });
    }
    covered.add(r.key);
  }
  for (const key of order) project(history[key - 1]);
  const pending = history.filter(r => eligible(r) && !covered.has(r.key));
  return queries.map(query => {
    if (query.token !== null) {
      const [min, max] = tokens.get(query.token) ?? [Infinity, -Infinity];
      const keys = pending.flatMap(r => r.rows.filter(v => v.token === query.token).map(v => v.customer));
      return resolve(Math.min(min, ...keys), Math.max(max, ...keys));
    }
    let latest = records.get(query.id);
    for (const r of pending.filter(sameSource)) {
      const value = r.rows.find(v => v.id === query.id);
      if (value && (!latest || latest.key < r.key)) latest = { key: r.key, value };
    }
    return latest?.value.token === null ? latest.value.customer : null;
  });
}

it("matches 065 for all coverage subsets, including old identities, collisions, missing rows and reassigned records", () => {
  const expected = queries.map(scan);
  expect(expected).toEqual([10, 10, 11, "ambiguous", "ambiguous", 100, null, 20, null, 41, null, null]);
  for (let mask = 0; mask < 2 ** history.length; mask++) {
    const order = history.filter(r => mask & (1 << (r.key - 1))).map(r => r.key);
    expect(indexed(order)).toEqual(expected);
    expect(indexed([...order].reverse().concat(order))).toEqual(expected);
  }
});
