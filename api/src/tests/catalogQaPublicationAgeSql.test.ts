import { readCatalogScheduleChoicesSql } from "../lib/catalogScheduleChoicesSqlRepository";
import { describe, expect, it } from "vitest";
import { catalogChecklistErpSnapshotsSql, catalogErpAutocompleteSql } from "../lib/catalogCustomerSnapshotsSqlRepository";
import { readCatalogMasterInventorySql, readCatalogObservedInventorySql } from "../lib/catalogMasterInventorySqlRepository";
import { readCatalogObservedInventoryV2Sql } from "../lib/catalogObservedInventoryV2SqlRepository";
import { retainedQaCatalogPublicationSql } from "../lib/catalogQaPublicationAgeSql";
import { catalogDisplayIdentitySql, catalogConsultationIdentitySql, catalogReconciledIdentitySql } from "../lib/catalogReconciledIdentitySql";
import { readCatalogSagEvidenceSql } from "../lib/catalogSagCustomerEvidenceSqlRepository";

describe("Vigencia de publicaciones del catálogo en QA", () => {
  it("el inventario y el selector visual admiten la ventana de 24 h de ERP en producción", () => {
    for (const q of [catalogDisplayIdentitySql, readCatalogObservedInventoryV2Sql, readCatalogScheduleChoicesSql]) {
      expect(q).toContain("DB_NAME()=N'PortalSAGWeb'");
      expect(q).toContain("b.source_role='erp-customers' AND r.observed_at>=DATEADD(hour,-24,@observedNow)");
      expect(q).toContain("head.attempt_status='failed' OR (@environment='production' AND r.verified_until<=@observedNow)");
      expect(q).toContain("r.attempt_ordinal<h.attempt_ordinal");
      expect(q).toContain("a.revoked_at IS NULL");
    }
    for (const q of [catalogConsultationIdentitySql, catalogReconciledIdentitySql, catalogErpAutocompleteSql,
      catalogChecklistErpSnapshotsSql, readCatalogSagEvidenceSql("operational")]) {
      expect(q).not.toContain("DATEADD(hour,-24");
      expect(q).not.toContain("r.attempt_ordinal<h.attempt_ordinal");
    }
  });
  it.each([catalogChecklistErpSnapshotsSql, catalogErpAutocompleteSql, readCatalogObservedInventorySql,
    readCatalogObservedInventoryV2Sql, catalogConsultationIdentitySql, readCatalogSagEvidenceSql("consultation")])(
    "consulta en QA conserva publicaciones exitosas, sin relajar los demás controles", (statement) => {
      expect(retainedQaCatalogPublicationSql).toBe("(@environment='qa' AND DB_NAME()=N'PortalSAGWeb-TEST')");
      expect(statement).toContain(` OR ${retainedQaCatalogPublicationSql}`);
      expect(statement).toContain("h.attempt_status='succeeded'");
      expect(statement).toContain("r.attempt_ordinal=h.attempt_ordinal");
      expect(statement).toContain("r.profile_version=p.row_version");
      expect(statement).toContain("r.binding_version=b.row_version");
      expect(statement).toContain("r.observed_at<=");
    },
  );
  it.each([readCatalogMasterInventorySql, catalogReconciledIdentitySql, readCatalogSagEvidenceSql("operational")])(
    "la prueba operativa sigue exigiendo vigencia incluso en QA", (statement) => {
      expect(statement).not.toContain(retainedQaCatalogPublicationSql);
      expect(statement).toContain("r.verified_until>");
    },
  );
});
