import sql from "mssql";
import { catalogDisplayIdentityHeadsSql } from "./catalogReconciledIdentitySql";
import type { CatalogEnvironment } from "./catalogSourceConfiguration";
import { runSqlTransaction } from "./sqlTransaction";

// Use the captured heads in the same transaction as the page. Never expose source or revision keys.
export const catalogDisplayRevisionSql = `CONVERT(char(64), HASHBYTES('SHA2_256', (
  SELECT @observedActor AS actor_key, @observedIsSuper AS is_super, @observedSagReady AS sag_ready,
    (SELECT a.source_key,a.source_id,a.label FROM @observedAllowed a ORDER BY a.source_key FOR JSON PATH) AS [scope],
    -- Even an inaccessible ERP without a publication can prevent a SAG-only identity.
    (SELECT b.source_key FROM @observedErpBindings b ORDER BY b.source_key FOR JSON PATH) AS [bindings],
    (SELECT h.source_key,h.revision_key,head.attempt_status,
      CASE WHEN r.verified_until>@observedNow THEN 1 ELSE 0 END AS fresh
    FROM @observedHeads h
    JOIN settings.catalog_customer_revision_heads head ON head.catalog_source_key=h.source_key
    JOIN core.catalog_customer_source_revisions r ON r.revision_key=h.revision_key
    -- Reconciliation considers collisions across all active heads, including other ERPs.
    ORDER BY h.source_key FOR JSON PATH) AS [revisions]
  FOR JSON PATH, INCLUDE_NULL_VALUES
)), 2)`;

export function displayRevisionStamp(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9A-F]{64}$/.test(value)) throw new Error("catalog_display_revision_invalid");
  return value;
}

/** Recheck the live authorization and sealed heads after external I/O without loading the graph again. */
export async function readCatalogDisplayRevision(scope: {
  actorId: string; allowedSourceIds: ReadonlySet<string>; environment: CatalogEnvironment; matchKeyVersion: number;
}): Promise<string> {
  const result = await runSqlTransaction(transaction => new sql.Request(transaction)
    .input("actorId", sql.NVarChar(150), scope.actorId)
    .input("environment", sql.VarChar(10), scope.environment)
    .input("matchKeyVersion", sql.SmallInt, scope.matchKeyVersion)
    .input("sourceIds", sql.NVarChar(sql.MAX), JSON.stringify([...scope.allowedSourceIds]))
    .input("selectedSourceIds", sql.NVarChar(sql.MAX), null)
    .query(`${catalogDisplayIdentityHeadsSql}
      SELECT ${catalogDisplayRevisionSql} AS revisionStamp;`));
  return displayRevisionStamp(result.recordset[0]?.revisionStamp);
}
