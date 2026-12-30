import sql from "mssql";
import { getSqlPool } from "./sql";
import { runSqlTransaction } from "./sqlTransaction";
import { ChecklistError, checklistProgress, mayWriteChecklist } from "./checklistDomain";
import { prepareChecklistPrivateObject } from "./objectStorage";
import { describeTemplateEnvironment, type TemplateDefaultEnvironment } from "./checklistTemplateSchemas";

export type ChecklistActor = { id: string; email: string; canView: boolean; canCreate: boolean; isSuperAdmin: boolean };
type RequestSource = Pick<sql.ConnectionPool, "request"> | Pick<sql.Transaction, "request">;
type ChecklistRow = {
  id: string; clientId: string; clientName: string; templateId: string; templateName: string; versionNumber: number;
  environment: "testing" | "production" | "demo" | null; status: "in_progress" | "completed";
  ownerId: string; ownerName: string; createdAt: Date; completedAt: Date | null;
  checkedCount: number; pointCount: number; rowVersion: Buffer;
  updatedAt?: Date; completedByName?: string | null; pendingTitle?: string | null;
};
type PointRow = { id: string; position: number; title: string; detail: string | null; checked: boolean; notesJson: string | null };
type EvidenceRow = {
  id: string; pointId: string; kind: "image" | "video" | "file" | "link" | "text"; status: "saved";
  url: string | null; text: string | null; fileName: string | null; contentType: string | null; sizeBytes: number | string | null;
};
type CurrentTemplate = { id: string; name: string; number: number; defaultEnvironment: TemplateDefaultEnvironment | null; askEnvironmentOnCreate: boolean; requiresEnvironment: boolean };
type ChecklistOwner = { id: string; name: string };
export type ChecklistQuery = { status?: "in_progress" | "ready" | "completed"; q?: string; page: number; environment?: NonNullable<ChecklistRow["environment"]> | "none"; ownerId?: string };

export function requireChecklistView(actor: ChecklistActor) {
  if (!actor.canView && !actor.isSuperAdmin) throw new ChecklistError(403, "forbidden", "No tiene permiso para ver checklists.");
}

const from = `FROM implementation.implementation_checklists c
  JOIN implementation.checklist_templates t ON t.id=c.template_id
  JOIN implementation.checklist_template_versions v ON v.id=c.version_id AND v.template_id=c.template_id
  JOIN security.users u ON u.user_key=c.owner_user_id
  LEFT JOIN security.users done ON done.user_key=c.completed_by`;
const progress = `OUTER APPLY (
  SELECT COUNT(*) AS pointCount, COALESCE(SUM(CONVERT(int,p.checked)),0) AS checkedCount
  FROM implementation.implementation_checklist_points p WHERE p.checklist_id=c.id
) AS a
OUTER APPLY (
  SELECT TOP (1) tp.title FROM implementation.implementation_checklist_points p
  JOIN implementation.checklist_template_points tp ON tp.id=p.template_point_id AND tp.version_id=p.version_id
  WHERE p.checklist_id=c.id AND p.checked=0 ORDER BY p.position
) AS pending`;
const summary = `c.id, c.client_id AS clientId, c.client_name_snapshot AS clientName, c.template_id AS templateId,
  t.name AS templateName, v.number AS versionNumber, c.environment, c.status, u.source_id AS ownerId, u.display_name AS ownerName,
  c.created_at AS createdAt, c.completed_at AS completedAt, c.updated_at AS updatedAt, done.display_name AS completedByName,
  pending.title AS pendingTitle,a.pointCount, a.checkedCount, c.row_version AS rowVersion`;

export function projectChecklistSummary(row: ChecklistRow, actor: ChecklistActor) {
  const owner = mayWriteChecklist(actor, row.ownerId);
  return {
    id: row.id.toLowerCase(), clientId: row.clientId.toLowerCase(), clientName: row.clientName, templateId: row.templateId.toLowerCase(),
    templateName: row.templateName, versionNumber: row.versionNumber, environment: row.environment, status: row.status,
    ownerId: row.ownerId, ownerName: row.ownerName, progress: checklistProgress(row.checkedCount, row.pointCount),
    createdAt: row.createdAt.toISOString(), completedAt: row.completedAt?.toISOString() ?? null,
    updatedAt: (row.updatedAt ?? row.createdAt).toISOString(), completedByName: row.completedByName ?? null,
    pendingTitle: row.pendingTitle ?? null, checkedCount: row.checkedCount, pointCount: row.pointCount,
    canEdit: owner && row.status === "in_progress", canDelete: owner,
  };
}

const currentTemplatesSql = `
      SELECT t.id,t.name,v.number,v.requires_environment AS requiresEnvironment,
        CASE WHEN t.default_environment='testing' THEN 'test' ELSE t.default_environment END AS defaultEnvironment,
        t.ask_environment_on_create AS askEnvironmentOnCreate
      FROM implementation.checklist_templates t JOIN implementation.checklist_template_versions v ON v.template_id=t.id
      WHERE @canCreate=1 AND t.deleted_at IS NULL AND v.deleted_at IS NULL AND v.status='current' ORDER BY t.name,t.id;
`;

function projectCurrentTemplates(rows: CurrentTemplate[]) {
  return rows.map(t => ({
    ...t, ...describeTemplateEnvironment(t.defaultEnvironment, t.askEnvironmentOnCreate),
  }));
}

/** Direct navigation needs only the current template versions. */
export async function checklistCreateOptions(actor: ChecklistActor) {
  requireChecklistView(actor);
  if (!actor.canCreate && !actor.isSuperAdmin) throw new ChecklistError(403, "forbidden", "No tiene permiso para crear checklists.");
  const db = await getSqlPool();
  const result = await db.request().input("canCreate", sql.Bit, true).query<CurrentTemplate>(currentTemplatesSql);
  return { availableTemplates: projectCurrentTemplates(result.recordset) };
}

/** API-01: counts are filtered by name, independent of the current tab. */
export async function listChecklists(actor: ChecklistActor, filters: ChecklistQuery, source?: RequestSource) {
  requireChecklistView(actor);
  const db = source ?? await getSqlPool();
  const pageSize = 25;
  const result = await db.request()
    .input("query", sql.NVarChar(403), filters.q ? `%${filters.q.replace(/[~%_\[]/g, "~$&")}%` : null)
    .input("status", sql.VarChar(12), filters.status ?? null)
    .input("environment", sql.VarChar(12), filters.environment ?? null)
    .input("ownerId", sql.NVarChar(150), filters.ownerId ?? null)
    .input("offset", sql.Int, (filters.page - 1) * pageSize)
    .input("pageSize", sql.Int, pageSize)
    .input("canCreate", sql.Bit, actor.canCreate || actor.isSuperAdmin)
    .query(`
      SET NOCOUNT ON;
      DECLARE @scope table(id uniqueidentifier PRIMARY KEY, status varchar(12), updated_at datetime2(3), ready bit);
      INSERT @scope SELECT c.id,c.status,c.updated_at,CASE WHEN c.status='in_progress'
        AND EXISTS(SELECT 1 FROM implementation.implementation_checklist_points p WHERE p.checklist_id=c.id)
        AND NOT EXISTS(SELECT 1 FROM implementation.implementation_checklist_points p WHERE p.checklist_id=c.id AND p.checked=0)
        THEN 1 ELSE 0 END FROM implementation.implementation_checklists c
        JOIN implementation.checklist_templates t ON t.id=c.template_id
        JOIN security.users u ON u.user_key=c.owner_user_id
        WHERE c.deleted_at IS NULL AND (@environment IS NULL OR c.environment=@environment
          OR (@environment='none' AND c.environment IS NULL))
          AND (@ownerId IS NULL OR u.source_id=@ownerId) AND (@query IS NULL
          OR c.client_name_snapshot COLLATE Latin1_General_100_CI_AI LIKE @query ESCAPE N'~'
          OR t.name COLLATE Latin1_General_100_CI_AI LIKE @query ESCAPE N'~');
      SELECT COUNT(*) AS [all],
        COALESCE(SUM(CASE WHEN status='in_progress' THEN 1 ELSE 0 END),0) AS inProgress,
        COALESCE(SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END),0) AS completed,
        COALESCE(SUM(CONVERT(int,ready)),0) AS ready FROM @scope;
      ;WITH page_ids AS (SELECT id FROM @scope WHERE @status IS NULL OR status=@status OR (@status='ready' AND ready=1) ORDER BY updated_at DESC,id
        OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY)
      SELECT ${summary} ${from} JOIN page_ids pg ON pg.id=c.id ${progress}
      WHERE c.deleted_at IS NULL ORDER BY c.updated_at DESC,c.id;
      ${currentTemplatesSql}
      SELECT TOP (500) u.source_id AS id,u.display_name AS name FROM security.users u
        WHERE EXISTS(SELECT 1 FROM implementation.implementation_checklists c WHERE c.owner_user_id=u.user_key AND c.deleted_at IS NULL)
        ORDER BY u.display_name,u.source_id;
    `);
  if (result.recordsets.length !== 4) throw new Error("Unexpected checklist list result shape.");
  const [countRows, rows, templates, owners] = result.recordsets as unknown as [
    { all: number; inProgress: number; completed: number; ready: number }[], ChecklistRow[], CurrentTemplate[], ChecklistOwner[],
  ];
  const counts = countRows[0];
  return {
    items: rows.map((row) => projectChecklistSummary(row, actor)), counts,
    total: filters.status === "in_progress" ? counts.inProgress : filters.status === "completed" ? counts.completed : filters.status === "ready" ? counts.ready : counts.all,
    page: filters.page, pageSize, owners,
    ...(actor.canCreate || actor.isSuperAdmin ? { availableTemplates: projectCurrentTemplates(templates) } : {}),
  };
}

export async function readChecklistHistory(actor: ChecklistActor, id: string) {
  requireChecklistView(actor);
  const result = await (await getSqlPool()).request().input("id", sql.UniqueIdentifier, id).query(`
    SELECT id FROM implementation.implementation_checklists WHERE id=@id AND deleted_at IS NULL;
    SELECT TOP (200) l.source_id AS id,l.action,l.performed_at AS [at],
      COALESCE(u.display_name,l.performed_by) AS actorName,
      TRY_CONVERT(int,JSON_VALUE(l.metadata_json,'$.checkedCount')) AS checkedCount,
      TRY_CONVERT(int,JSON_VALUE(l.metadata_json,'$.pointCount')) AS pointCount
    FROM audit.audit_logs l LEFT JOIN security.users u ON u.source_id=l.performed_by
    WHERE l.entity_type='implementation_checklist' AND l.entity_source_id=CONVERT(nvarchar(36),@id)
      AND l.action IN ('checklist_created','checklist_saved','checklist_completed','checklist_reopened','checklist_deleted')
    ORDER BY l.performed_at DESC,l.source_id DESC;
  `);
  const [headers, items] = result.recordsets as unknown as [unknown[], unknown[]];
  if (!headers?.length) throw new ChecklistError(404, "not_found", "No se encontró el checklist.");
  return items;
}

/** API-04: read the pinned version, never the template's current pointer. Pending uploads are session-local. */
export async function readChecklist(actor: ChecklistActor, id: string, source?: RequestSource): Promise<Awaited<ReturnType<typeof readChecklistDetail>>> {
  requireChecklistView(actor);
  if (source) return readChecklistDetail(actor, id, source);
  const pool = await getSqlPool();
  const lookup = await pool.request().input("id", sql.UniqueIdentifier, id).query<{ templateId: string }>(
    "SELECT template_id AS templateId FROM implementation.implementation_checklists WHERE id=@id AND deleted_at IS NULL;",
  );
  const templateId = lookup.recordset[0]?.templateId;
  if (!templateId) throw new ChecklistError(404, "not_found", "No se encontró el checklist.");
  return runSqlTransaction(async (tx) => {
    // Same lock order as writes; template_id is immutable once the checklist exists.
    await tx.request().input("templateId", sql.UniqueIdentifier, templateId).query(
      "SELECT id FROM implementation.checklist_templates WITH(HOLDLOCK) WHERE id=@templateId;",
    );
    await tx.request().input("id", sql.UniqueIdentifier, id).query(
      "SELECT id FROM implementation.implementation_checklists WITH(HOLDLOCK) WHERE id=@id;",
    );
    return readChecklistDetail(actor, id, tx);
  });
}

async function readChecklistDetail(actor: ChecklistActor, id: string, db: RequestSource) {
  const result = await db.request().input("id", sql.UniqueIdentifier, id).query(`
    SELECT ${summary} ${from} ${progress} WHERE c.id=@id AND c.deleted_at IS NULL;
    SELECT tp.id,p.position,tp.title,tp.detail,p.checked,p.notes_json AS notesJson
    FROM implementation.implementation_checklist_points p
    JOIN implementation.implementation_checklists c ON c.id=p.checklist_id AND c.deleted_at IS NULL
    JOIN implementation.checklist_template_points tp ON tp.id=p.template_point_id AND tp.version_id=p.version_id
    WHERE p.checklist_id=@id ORDER BY p.position;
    SELECT e.id,e.template_point_id AS pointId,e.kind,e.status,e.url,e.[text],e.file_name AS fileName,
      e.content_type AS contentType,e.size_bytes AS sizeBytes
    FROM implementation.implementation_checklist_evidence e
    JOIN implementation.implementation_checklists c ON c.id=e.checklist_id AND c.deleted_at IS NULL
    WHERE e.checklist_id=@id AND e.deleted_at IS NULL AND e.status='saved' ORDER BY e.created_at,e.id;
  `);
  if (result.recordsets.length !== 3) throw new Error("Unexpected checklist detail result shape.");
  const [heads, points, evidence] = result.recordsets as unknown as [ChecklistRow[], PointRow[], EvidenceRow[]];
  const head = heads[0];
  if (!head) throw new ChecklistError(404, "not_found", "No se encontró el checklist.");
  return {
    ...projectChecklistSummary(head, actor), rowVersion: head.rowVersion.toString("base64"),
    canReopen: head.status === "completed" && mayWriteChecklist(actor, head.ownerId),
    evidenceStorageConfigured: (() => {
      try { prepareChecklistPrivateObject("00000000-0000-4000-8000-000000000000", ".bin"); return true; } catch { return false; }
    })(),
    points: points.map(({ notesJson, ...point }) => ({
      ...point, id: point.id.toLowerCase(), notes: notesJson === null ? null : JSON.parse(notesJson),
      evidence: evidence.filter(({ pointId }) => pointId.toLowerCase() === point.id.toLowerCase()).map((item) => ({
        ...item, id: item.id.toLowerCase(), pointId: item.pointId.toLowerCase(),
        sizeBytes: item.sizeBytes === null ? null : Number(item.sizeBytes),
      })),
    })),
  };
}
