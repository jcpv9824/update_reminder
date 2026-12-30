import { api } from "../../api/client";
import { sistemasEntrada, VIAS } from "./logica";
import type { Adjunto, DatosFormulario, DocEnriquecido, EstadoEntrada, Sistema, TipoEntrada } from "./tipos";

export type Me = { user: { id: string; displayName: string; email: string }; views: string[]; defaultView: string | null; areas: string[]; permissions: string[]; publicEnabled: boolean; storageAvailable: boolean; clientCatalogAvailable: boolean; canUseSavedReports?: boolean; superAdmin?: boolean };
export type RouteDto = { via: "barra_lateral" | "barra_navegacion" | "texto"; viaText?: string; submenus: string[]; option: string };
export type ActionDto = { code: string; label: string; detail: DocEnriquecido | null };
export type AttachmentDto = { group: "reglas_negocio" | "video"; kind: "enlace"; url: string; label?: string | null } | { group: "reglas_negocio" | "video"; kind: "archivo"; fileId: string; name?: string };
export type RoundDto = { id: string; roundNo: number; revisionNo: number; holderId: string; holderName: string; status: string; etag: string; takenAt: string | null; closedAt: string | null; checklist: { itemNo: number; label: string; checked: boolean }[]; notes: { id: string; body: DocEnriquecido; createdAt: string; createdById: string }[]; noteDraft: DocEnriquecido | null };
export type EntryDto = { id: string; number: string; status: EstadoEntrada | "eliminada"; canDelete?: boolean; type: TipoEntrada | null; system: Sistema | null; systems?: Sistema[]; developer: { id: string; displayName: string }; clientName: string | null; initialTesterId: string | null; whatChanged: DocEnriquecido | null; summary: string | null; primaryRoute: string | null; routes: RouteDto[]; requiredActions: ActionDto[]; attachments: AttachmentDto[]; rounds: RoundDto[]; findings: { id: string; number: number; roundNo: number; body: DocEnriquecido; createdById: string; annulled: { reason: string; at: string } | null }[]; participants: { id: string; displayName: string; role: string }[]; log: { action: string; byId: string; at: string; reason: string | null }[]; revisions: { revisionNo: number; kind: string; correctionNote: DocEnriquecido | null; publishedAt: string }[]; clientText: { showToClients: boolean; title: string | null; body: DocEnriquecido | null; etag: string } | null; etag: string; createdAt: string; updatedAt: string; releaseMonth: string | null };
export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
export type Advisors = { initialAssigneeName?: string | null; lastTesterName?: string | null };
export type EntrySummary = Pick<EntryDto, "id" | "number" | "type" | "system" | "systems" | "canDelete" | "developer" | "summary" | "primaryRoute" | "initialTesterId" | "etag" | "createdAt" | "updatedAt" | "releaseMonth"> & Advisors & { status: EstadoEntrada; holder: { id: string; displayName: string } | null; checklistDone: number; checklistTotal: number; openFindings: number; resultAt: string | null; showToClients?: boolean };
export type PublicItem = { publicId: string; category: string; releaseMonth: string; title: string; summary: string; whereToFind: string };
export type PublicDetail = PublicItem & { body: DocEnriquecido };
export type UserLookup = { id: string; displayName: string; email?: string; active?: boolean };
export type ErpClientLookup = { id: string; label: string };
export type ConfigDto = { settings: { publicEnabled: boolean; etag: string }; actions: { id: string; code: string; label: string; active: boolean; sortOrder: number; isOther: boolean; etag: string }[]; publicUrl: string };
export type ReportPreview = { html: string; entryCount: number; approvedCount: number; failedCount: number; snapshotSha256: string };
export type ReportInput = { include: "todas" | "aprobadas" | "fallidas"; filters?: Record<string, string> };
export type RoundProgress = { items: { itemNo: number; checked: boolean }[]; body: DocEnriquecido | null };
export type SavedReport = { id: string; generatedAt: string; generatedBy: { id: string; displayName: string }; entryCount: number; approvedCount: number; failedCount: number; canDelete: boolean };
type Filters = Record<string, string | number | undefined>;
const query = (filters: Filters) => new URLSearchParams(Object.entries(filters).filter(([,v]) => v !== undefined && v !== "").map(([k,v]) => [k, String(v)])).toString();
export function mutationOptions(etag?: string, persistent = false, idempotencyKey?: string) { return { headers: { ...(etag ? { "If-Match": etag } : {}), ...(persistent ? { "Idempotency-Key": idempotencyKey ?? crypto.randomUUID() } : {}) } }; }
export function richLayoutVersion(...documents: (DocEnriquecido | null | undefined)[]) {
  const pending = documents.flatMap(doc => doc?.content ?? []);
  let legacy = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === "inlineImage") return { editorLayoutVersion: 2 as const };
    if (node.type === "imageWithText") legacy = true;
    if (node.content) pending.push(...node.content);
  }
  return legacy ? { editorLayoutVersion: 1 as const } : {};
}
export const whatsNewApi = {
  me: () => api.get<Me>("/whats-new/me"),
  list: (filters: Filters, queue = false, signal?: AbortSignal) => api.get<Page<EntrySummary>>(`/whats-new/${queue ? "queue" : "entries"}?${query(filters)}`, { signal }),
  detail: (id: string, signal?: AbortSignal) => api.get<EntryDto & Advisors>(`/whats-new/entries/${encodeURIComponent(id)}`, { signal }),
  deleteEntry: (id: string, etag: string) => api.del<void>(`/whats-new/entries/${encodeURIComponent(id)}`, mutationOptions(etag)),
  draft: (body: ReturnType<typeof draftFromForm>, entry?: EntryDto, createKey?: string) => entry ? api.put<EntryDto>(`/whats-new/entries/${entry.id}/draft`, { ...body, ...richLayoutVersion(entry.whatChanged, body.whatChanged) }, mutationOptions(entry.etag)) : api.post<EntryDto>("/whats-new/entries", { ...body, ...richLayoutVersion(body.whatChanged) }, mutationOptions(undefined, true, createKey)),
  command: (id: string, action: string, etag: string, body: unknown = {}, key?: string) => api.post<EntryDto & Advisors>(`/whats-new/entries/${encodeURIComponent(id)}/${action}`, body, mutationOptions(etag, true, key)),
  progress: (roundId: string, etag: string, body: RoundProgress) => api.patch<EntryDto & Advisors>(`/whats-new/rounds/${encodeURIComponent(roundId)}/round-progress`, body, mutationOptions(etag)),
  lookup: <T = UserLookup>(kind: string, q = "") => api.get<T[]>(`/whats-new/lookups/${kind}?${query({ q })}`),
  lookupErpClients: (q: string, signal?: AbortSignal) => api.get<ErpClientLookup[]>(`/whats-new/lookups/clients?${query({ q })}`, { signal }),
  preview: (body: ReportInput) => api.post<ReportPreview>("/whats-new/reports/preview", body),
  savedReports: (page: number) => api.get<Page<SavedReport>>(`/whats-new/reports/saved?${query({ page, pageSize: 20 })}`),
  saveReport: (body: ReportInput & { previewSha256: string }, key: string) => api.post<{ id: string }>("/whats-new/reports/saved", body, mutationOptions(undefined, true, key)),
  deleteReport: (id: string) => api.del<void>(`/whats-new/reports/${encodeURIComponent(id)}`),
  publicList: (filters: Filters, signal?: AbortSignal) => api.get<Page<PublicItem> & { enabled: boolean }>(`/public/novedades?${query({ pageSize: 20, ...filters })}`, { signal }),
  publicDetail: (id: string, signal?: AbortSignal) => api.get<PublicDetail>(`/public/novedades/${encodeURIComponent(id)}`, { signal }),
};

/** One session per mounted form/actor. Resolve an uncertain create before updating
 * changed input: replay the original body and key, then PUT the latest form to
 * that same entry. Never retain draft contents globally or in browser storage. */
export function createDraftSaveSession() {
  type Draft = ReturnType<typeof draftFromForm>;
  let pending: { body: Draft; serialized: string; key: string } | undefined;
  let created: EntryDto | undefined;
  return async (body: Draft, entry?: EntryDto): Promise<EntryDto> => {
    const existing = entry ?? created;
    if (existing) { const result = await whatsNewApi.draft(body, existing); created = result; return result; }
    const serialized = JSON.stringify(body);
    pending ??= { body: JSON.parse(serialized) as Draft, serialized, key: crypto.randomUUID() };
    const original = pending;
    // Retain original state for uncertain outcomes (network/5xx/timeouts). Only
    // explicit validation or pre-mutation denials permit a corrected new POST.
    try { created = await whatsNewApi.draft(original.body, undefined, original.key); }
    catch (error) {
      const status = (error as { status?: number }).status;
      if (status && [400, 401, 403, 404, 413, 415, 422, 428, 429].includes(status)) pending = undefined;
      throw error;
    }
    pending = undefined;
    if (serialized !== original.serialized) created = await whatsNewApi.draft(body, created);
    return created;
  };
}

export function draftFromForm(data: DatosFormulario, clientId?: string | null) {
  const isNew = data.tipo === "nuevo";
  const systems = sistemasEntrada(data);
  const webOnly = systems.length === 1 && systems[0] === "sag_web";
  const normalized = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return { type: data.tipo === "rediseno" ? "mejora" : data.tipo, systems,
    routes: data.rutas.map((r): RouteDto => {
      const viaText = normalized(r.niveles[0]?.valor ?? "");
      const navigation = webOnly && VIAS.includes(viaText);
      return { via: navigation ? viaText === "Barra lateral" ? "barra_lateral" : "barra_navegacion" : "texto", ...(!navigation ? { viaText } : {}), submenus: r.niveles.slice(1, -1).map(l => normalized(l.valor)), option: normalized(r.niveles.at(-1)?.valor ?? "") };
    }),
    whatChanged: data.queCambio, requiredActions: data.acciones.map(a => ({ actionCode: a.accionId, detail: a.texto })),
    ...(isNew && clientId !== undefined ? { clientId } : {}), initialTesterId: isNew ? data.asesorInicialId || null : null,
    attachments: isNew ? [...data.reglasNegocio.map(a => referenceDto("reglas_negocio", a)), ...data.videos.map(a => referenceDto("video", a))] : [],
  };
}
function referenceDto(group: AttachmentDto["group"], a: Adjunto): AttachmentDto {
  return a.clase === "archivo" ? { group, kind: "archivo", fileId: a.id } : { group, kind: "enlace", url: a.url, label: a.nombre };
}
function referenceFromDto(a: AttachmentDto, i: number): Adjunto {
  return a.kind === "archivo"
    ? { id: a.fileId, clase: "archivo", nombre: a.name || "Archivo adjunto", url: "" }
    : { id: `${a.group}-${i}`, clase: "enlace", nombre: a.label ?? "", url: a.url };
}
export function routeDtoText(r: RouteDto): string { return [r.via === "texto" ? r.viaText ?? "" : r.via === "barra_lateral" ? "Barra lateral" : "Barra de navegación", ...r.submenus, r.option].join(" › "); }
export function formFromEntry(e: EntryDto): DatosFormulario { return { tipo: e.type === "rediseno" ? "mejora" : e.type, sistema: e.system, sistemas: sistemasEntrada(e), rutas: e.routes.map((r,i) => ({ id: `route-${i}`, niveles: [{ valor: r.via === "texto" ? r.viaText ?? "" : r.via === "barra_lateral" ? "Barra lateral" : "Barra de navegación" }, ...r.submenus.map(valor => ({ valor })), { valor: r.option }] })), queCambio: e.whatChanged, acciones: e.requiredActions.map(a => ({ accionId: a.code, nombre: a.label, texto: a.detail })), cliente: e.clientName ?? "", asesorInicialId: e.initialTesterId ?? "", reglasNegocio: e.attachments.filter(a => a.group === "reglas_negocio").map(referenceFromDto), videos: e.attachments.filter(a => a.group === "video").map(referenceFromDto) }; }

/** Private rendering accepts only file IDs, never a request URL from document content. */
// Keep the same bounds as the API rich-text image schema.
export const privateImageWidth = { min: 16, max: 2000 } as const;
export function validPrivateImageWidth(width: unknown): number | undefined {
  return typeof width === "number" && Number.isInteger(width) && width >= privateImageWidth.min && width <= privateImageWidth.max ? width : undefined;
}

export function safeDisplayDoc(doc: DocEnriquecido | null, publicProfile = false, privateMedia = false): DocEnriquecido | null {
  if (!doc) return null;
  function clean(node: DocEnriquecido, depth: number): DocEnriquecido | null {
    if (depth > 10 || (publicProfile && ["mencion", "codeBlock"].includes(node.type ?? ""))) return null;
    if (node.type === "imageWithText") {
      const children = node.content;
      if (depth !== 1 || publicProfile || !children || children.length !== 2 ||
        children[0]?.type !== "image" || children[1]?.type !== "paragraph") return null;
      const paragraph = clean(children[1], depth + 1);
      const image = clean(children[0], depth + 1);
      return paragraph && image ? { type: "imageWithText", content: [image, paragraph] } : paragraph;
    }
    if (node.type === "image" || node.type === "inlineImage" || node.type === "adjuntoArchivo") {
      const id: unknown = node.attrs?.fileId;
      if (publicProfile || !privateMedia || typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
      const short = (value: unknown) => typeof value === "string" ? value.slice(0, 200) : undefined;
      const width = validPrivateImageWidth(node.attrs?.width);
      return node.type !== "adjuntoArchivo" ? { type: node.type, attrs: { fileId: id, alt: short(node.attrs?.alt), ...(width === undefined ? {} : { width }) } }
        : { type: "adjuntoArchivo", attrs: { fileId: id, nombre: short(node.attrs?.nombre) ?? "Archivo adjunto" } };
    }
    if (publicProfile && node.marks?.some(m => m.type === "code")) return null;
    const allowed = ["doc", "paragraph", "text", "heading", "bulletList", "orderedList", "listItem", "blockquote", "hardBreak", "horizontalRule", "codeBlock", "mencion"];
    if (!allowed.includes(node.type ?? "")) return null;
    const marks = node.marks?.flatMap(m => {
      if (["bold", "italic", "underline", "strike", ...(!publicProfile ? ["code"] : [])].includes(m.type)) return [{ type: m.type }];
      if (m.type === "textStyle" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(m.attrs?.color ?? "")) return [{ type: "textStyle", attrs: { color: m.attrs?.color } }];
      if (m.type === "link") { try { const u = new URL(m.attrs?.href); if (["https:", "http:", ...(!publicProfile ? ["mailto:"] : [])].includes(u.protocol) && !u.username && !u.password) return [{ type: "link", attrs: { href: u.href } }]; } catch { /* unsafe URL omitted */ } }
      return [];
    });
    return { type: node.type, ...(node.text !== undefined ? { text: node.text } : {}), ...(node.attrs && ["heading", "orderedList", "mencion"].includes(node.type ?? "") ? { attrs: node.attrs } : {}), ...(marks?.length ? { marks } : {}), ...(node.content ? { content: node.content.slice(0, 3000).map(n => clean(n, depth + 1)).filter((n): n is DocEnriquecido => !!n) } : {}) };
  }
  return clean(doc, 0);
}
export const storagePending = "El almacenamiento de archivos todavía no está conectado. Las imágenes, documentos y videos no se pueden subir ni descargar todavía.";
export function errorMessage(error: unknown) {
  const e = error as Error & { status?: number; data?: { code?: unknown } };
  return e.status === 409 && (!e.data?.code || e.data.code === "version_desactualizada")
    ? "Otra persona modificó esta información. Recarga para ver la versión vigente; tus cambios no se han enviado."
    : e.message || "No fue posible completar la operación.";
}
