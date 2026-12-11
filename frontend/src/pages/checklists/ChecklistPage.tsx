import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorEnriquecido } from "../queHayDeNuevo/componentes/EditorEnriquecido";
import { checklistsApi } from "./api";
import { ChecklistDialog, ErrorNotice, Loading, useTemplateKeys } from "./components";
import { implementationPath } from "./ImplementationChecklistsRoutes";
import { checklistDate, updateDefaultChecklistList, environmentNames } from "./ChecklistsPage";
import { ExistingChecklistLink } from "./NewChecklistPage";
import { EvidencePanel, PointMediaProvider, noteImageIds, removeEvidenceFromNotes } from "./ChecklistEvidence";
import { validarArchivoPrivado } from "../queHayDeNuevo/componentes/archivosPrivados";
import type { ChecklistDetail, ChecklistPoint, RichDoc, SaveChecklist, Evidence } from "./types";
export default function ChecklistPage() {
  const { id = "" } = useParams(); const keys = useTemplateKeys();
  const [search] = useSearchParams();
  const readOnly = search.get("modo") === "ver";
  const detail = useQuery({ queryKey: [...keys, "detail", id], queryFn: () => checklistsApi.detail(id), staleTime: 15_000, refetchOnWindowFocus: "always" });
  if (detail.isPending) return <Loading />;
  if (detail.error) return <><ErrorNotice error={detail.error} /><button onClick={() => detail.refetch()}>Reintentar</button></>;
  return <ChecklistEditor initial={detail.data} readOnly={readOnly} key={`${id}:${readOnly ? detail.data.rowVersion : "edit"}`} />;
}
const meaningful = (doc: RichDoc | null): boolean => !!doc && (!!doc.text?.trim() || (["image", "inlineImage"].includes(doc.type ?? "") && !!doc.attrs?.fileId) || !!doc.content?.some(meaningful));
const snapshot = (points: ChecklistPoint[]) => JSON.stringify(points.map(p => ({ id: p.id, checked: p.checked, notes: p.notes, evidence: p.evidence.map(e => e.id) })));
const historyLabels: Record<string, string> = { checklist_created: "Creó", checklist_saved: "Guardó", checklist_completed: "Finalizó", checklist_reopened: "Reabrió", checklist_deleted: "Eliminó" };
/** P03 / CA12–15,21,34–36. All edits are local until explicit save/complete. */
function ChecklistEditor({ initial, readOnly }: { initial: ChecklistDetail; readOnly: boolean }) {
  const [saved] = useState(initial); const [points, setPoints] = useState(() => [...initial.points].sort((a,b) => a.position - b.position)); const [baseline] = useState(() => snapshot(initial.points));
  const [error, setError] = useState(""); const [missing, setMissing] = useState<string[]>([]); const [deleting, setDeleting] = useState(false);
  const [exitTo, setExitTo] = useState<string | null>(null); const [historyOpen, setHistoryOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState<ReadonlySet<string>>(new Set());
  const [removedEvidence, setRemovedEvidence] = useState<string[]>([]); const [uploading, setUploading] = useState(0);
  const inlineUploads = useRef(new Set<string>());
  const [transition, setTransition] = useState<"complete" | "reopen" | null>(null);
  const transfers = useRef<AbortController>();
  useEffect(() => { const control = new AbortController(); transfers.current = control; return () => control.abort(); }, []);
  const keys = useTemplateKeys(); const qc = useQueryClient(); const navigate = useNavigate();
  const dirty = snapshot(points) !== baseline || removedEvidence.length > 0;
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!anchor || anchor.download || (anchor.target && anchor.target !== "_self")) return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin || url.pathname + url.search === window.location.pathname + window.location.search) return;
      event.preventDefault(); event.stopPropagation(); setExitTo(url.pathname + url.search + url.hash);
    };
    const index = window.history.state?.idx;
    let restoring = false;
    const pop = (event: PopStateEvent) => {
      if (restoring) { restoring = false; return; }
      const target = event.state?.idx;
      if (typeof index !== "number" || typeof target !== "number" || target === index) return;
      event.stopImmediatePropagation();
      setExitTo(window.location.pathname + window.location.search + window.location.hash);
      restoring = true;
      window.history.go(index - target);
    };
    window.addEventListener("beforeunload", unload); document.addEventListener("click", click, true); window.addEventListener("popstate", pop, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", click, true); window.removeEventListener("popstate", pop, true); };
  }, [dirty]);
  const history = useQuery({ queryKey: [...keys, "history", saved.id], queryFn: () => checklistsApi.history(saved.id), enabled: historyOpen });
  const remoteChanged = initial.rowVersion !== saved.rowVersion;
  const editable = !readOnly && saved.status === "in_progress" && saved.canEdit && initial.canEdit && !remoteChanged;
  const detailKey = [...keys, "detail", saved.id];
  async function acceptWrite(result: ChecklistDetail, action: "save" | "complete" | "reopen") {
    await qc.cancelQueries({ queryKey: detailKey, exact: true });
    qc.setQueryData(detailKey, result);
    void qc.invalidateQueries({ queryKey: [...keys, "history", result.id], refetchType: "none" });
    const { points: _points, rowVersion: _version, canReopen: _reopen, evidenceStorageConfigured: _storage, ...row } = result;
    updateDefaultChecklistList(qc, keys, saved, row);
    const count = `${result.points.filter(p => p.checked).length} de ${result.points.length}`;
    const prefix = `Checklist de ${result.clientName}`;
    const message = action === "complete" ? `${prefix} finalizado` : action === "reopen" ? `${prefix} reabierto` :
      result.progress === 100 ? `${prefix} guardado al 100 %. Ábralo y use Guardar y finalizar para cerrarlo.` : `${prefix} guardado (${count})`;
    navigate(implementationPath, { state: { checklistFlash: { message, checklistId: result.id } } });
  }
  const write = useMutation({ mutationFn: ({ complete, body }: { complete: boolean; body: SaveChecklist }) => checklistsApi.save(saved.id, { ...body, ...(complete ? { complete: true } : {}) }), onSuccess: (result, request) => acceptWrite(result, request.complete ? "complete" : "save"), onError: e => { const data = (e as { data?: { details?: { pointIds?: string[] } } }).data; if (Array.isArray(data?.details?.pointIds)) setMissing(data.details.pointIds); } });
  const reopen = useMutation({ mutationFn: () => checklistsApi.reopen(saved.id), onSuccess: result => acceptWrite(result, "reopen") });
  const remove = useMutation({ mutationFn: () => checklistsApi.remove(saved.id), onSuccess: () => {
    updateDefaultChecklistList(qc, keys, saved, null);
    navigate(implementationPath, { state: { checklistFlash: { message: `Checklist de ${saved.clientName} eliminado` } } });
  } });
  const busy = write.isPending || reopen.isPending || remove.isPending || uploading > 0;
  function addEvidence(pointId: string, evidence: Evidence) {
    setPoints(rows => rows.map(point => point.id === pointId ? { ...point, evidence: [...point.evidence.filter(e => e.id !== evidence.id), evidence] } : point));
  }
  function removeEvidence(pointId: string, evidence: Evidence) {
    if (evidence.status === "saved") setRemovedEvidence(ids => [...new Set([...ids, evidence.id])]);
    setPoints(rows => rows.map(point => point.id === pointId ? { ...point, notes: removeEvidenceFromNotes(point.notes, evidence.id), evidence: point.evidence.filter(e => e.id !== evidence.id) } : point));
  }
  async function uploadEvidence(point: ChecklistPoint, file: File, kind: "image" | "video" | "file") {
    if (!editable || point.evidence.length >= 20) throw new Error("No puede agregar más evidencias a este punto.");
    const transfer = transfers.current; if (!transfer || transfer.signal.aborted) throw new Error("La sesión de carga terminó.");
    setUploading(count => count + 1);
    try { const result = await checklistsApi.uploadEvidence(saved.id, point.id, kind, file, transfer.signal); transfer.signal.throwIfAborted(); if (result.pointId !== point.id || result.kind !== kind || result.status !== "pending" || !/^[0-9a-f-]{36}$/i.test(result.id)) throw new Error("La respuesta de evidencia no es válida."); addEvidence(point.id, result); return result; }
    finally { setUploading(count => count - 1); }
  }
  function submit(complete: boolean, confirmed = false) {
    if (!editable || busy) return;
    setError(""); setMissing([]);
    const pending = points.filter(p => !p.checked).map(p => p.id);
    if (complete && pending.length) { setMissing(pending); setError(pending.length === 1 ? "Falta 1 punto por marcar" : `Faltan ${pending.length} puntos por marcar`); return; }
    if (complete && !confirmed) { setTransition("complete"); return; }
    const pendingEvidence = points.flatMap(p => {
      const currentImages = new Set(noteImageIds(p.notes));
      return p.evidence.filter(e => e.status === "pending" && (!inlineUploads.current.has(e.id) || currentImages.has(e.id))).map(e => e.id);
    });
    write.mutate({ complete, body: { points: points.map(p => ({ pointId: p.id, checked: p.checked, notes: meaningful(p.notes) ? p.notes : null })), evidence: { add: pendingEvidence, remove: removedEvidence }, rowVersion: saved.rowVersion } });
  }
  const progress = points.length ? Math.round(100 * points.filter(p => p.checked).length / points.length) : 0;
  return <><nav className="checklists-migas" aria-label="Migas de pan">Implementación › <Link to={implementationPath}>Checklists</Link> › {saved.clientName}</nav><section className="tarjeta"><header className="checklists-heading"><Link to={implementationPath}>Volver</Link><h1>{saved.templateName} · v{saved.versionNumber}.0</h1><span className="checklists-estado">{saved.status === "completed" ? "Completado" : "En progreso"}</span>
    <div className="checklists-detail-actions"><button type="button" onClick={() => setHistoryOpen(true)}>Historial</button>
    {!readOnly && saved.canDelete && initial.canDelete && <details><summary aria-label="Más (⋯)">⋯</summary><button type="button" className="peligro" disabled={busy} onClick={e => { e.currentTarget.closest("details")?.removeAttribute("open"); setDeleting(true); }}>Eliminar</button></details>}</div></header>
    <div className="checklists-metadata"><span><strong>Cliente:</strong> {saved.clientName}</span>{saved.environment && <span><strong>Ambiente:</strong> {environmentNames[saved.environment]}</span>}<span><strong>Responsable:</strong> {saved.ownerName}</span><span><strong>Creado:</strong> {checklistDate(saved.createdAt)}</span><span><strong>Finalizado:</strong> {checklistDate(saved.completedAt)}{saved.completedByName && ` · ${saved.completedByName}`}</span><span>Avance: <progress max={100} value={progress} aria-label="Avance" /> {points.filter(p => p.checked).length} de {points.length}</span></div>
    {historyOpen && <ChecklistDialog title="Historial del checklist" close={() => setHistoryOpen(false)}>{history.isPending ? <Loading /> : history.error ? <ErrorNotice error={history.error} /> : <ul>{history.data.items.map(item => <li key={item.id}>{item.actorName} · {historyLabels[item.action]}{item.checkedCount !== null && item.pointCount !== null && ` (${item.checkedCount} de ${item.pointCount})`} · {new Date(item.at).toLocaleString("es-CO", { timeZone: "America/Bogota" })}</li>)}</ul>}</ChecklistDialog>}
    {exitTo && <ChecklistDialog title="Cambios sin guardar" close={() => setExitTo(null)}><p>Tiene cambios sin guardar. ¿Salir sin guardar?</p><button onClick={() => setExitTo(null)}>Seguir editando</button><button onClick={() => navigate(exitTo)}>Salir sin guardar</button></ChecklistDialog>}
    {readOnly && (initial.canEdit || initial.canReopen || initial.canDelete) && <Link to={`${implementationPath}/${saved.id}`}>{initial.canEdit ? "Editar checklist" : "Gestionar checklist"}</Link>}
    {!readOnly && remoteChanged && <p role="alert" className="alerta alerta-error">Alguien guardó este checklist mientras usted lo editaba. Copie lo que necesite y recargue.</p>}
    <div className="checklists-run-points">{points.map(p => <section key={p.id} className={`checklists-run-point${missing.includes(p.id) ? " checklists-point-missing" : ""}`}><label className="checklists-checkbox"><input type="checkbox" checked={p.checked} disabled={!editable || busy} aria-invalid={missing.includes(p.id) || undefined} onChange={e => { setPoints(rows => rows.map(point => point.id === p.id ? { ...point, checked: e.target.checked } : point)); setMissing(ids => ids.filter(id => id !== p.id)); }} />{p.title}</label>{p.detail?.trim() && <p className="checklists-point-detail">{p.detail}</p>}
      <div className="checklists-point-actions-row">{editable && <button type="button" disabled={busy} onClick={() => setNotesOpen(old => { const next = new Set(old); if (next.has(p.id)) next.delete(p.id); else next.add(p.id); return next; })}>{notesOpen.has(p.id) ? "Ocultar nota" : meaningful(p.notes) ? "Editar nota" : "+ Nota"}</button>}
      <EvidencePanel checklistId={saved.id} pointId={p.id} evidence={p.evidence.filter(e => (editable || e.status === "saved") && !inlineUploads.current.has(e.id) && !noteImageIds(p.notes).includes(e.id))} editable={editable} busy={busy} storageConfigured={saved.evidenceStorageConfigured ?? false} onAdd={e => addEvidence(p.id, e)} onRemove={e => removeEvidence(p.id, e)} upload={(file, kind) => uploadEvidence(p, file, kind)} onJsonBusy={active => setUploading(count => count + (active ? 1 : -1))} /></div>
      <PointMediaProvider checklistId={saved.id} pointId={p.id} evidence={p.evidence}>{editable && notesOpen.has(p.id) ? <div className="checklists-point-notes"><EditorEnriquecido valor={p.notes} onChange={notes => setPoints(rows => rows.map(point => point.id === p.id ? { ...point, notes } : point))} ariaLabel={`Notas de ${p.title}`} tamano="compacto" perfil="medio" archivosPrivados imagenesEnLinea hideFileAttachments soloLectura={write.isPending} cargarArchivo={async (file, kind) => { if (kind !== "imagen") throw new Error("Adjunte los documentos desde Evidencia."); if (!saved.evidenceStorageConfigured) throw new Error("No se pueden subir imágenes: el almacenamiento no está configurado. Avise al administrador."); validarArchivoPrivado(file, "imagen"); const result = await uploadEvidence(p, file, "image"); inlineUploads.current.add(result.id); return { fileId: result.id, name: result.fileName ?? file.name, mime: result.contentType ?? file.type, bytes: result.sizeBytes ?? file.size }; }} /></div> : meaningful(p.notes) && <div className="checklists-point-notes"><EditorEnriquecido valor={p.notes} soloLectura perfil="medio" archivosPrivados imagenesEnLinea hideAttachments /></div>}</PointMediaProvider>
    </section>)}</div><ErrorNotice error={write.error || reopen.error || remove.error} />{error && <div role="alert" className="alerta alerta-error">{error}</div>}<ExistingChecklistLink error={reopen.error} />
    {editable && <div className="acciones-formulario checklists-detail-footer"><span className="texto-ayuda">Los cambios no se guardan solos.</span><button onClick={() => dirty ? setExitTo(implementationPath) : navigate(implementationPath)}>Cancelar</button><button disabled={busy} onClick={() => submit(false)}>Guardar</button><button className="primario" disabled={busy || progress !== 100} onClick={() => submit(true)}>Guardar y finalizar</button>{progress !== 100 && <span>{points.filter(p => !p.checked).length === 1 ? "Falta 1 punto por marcar" : `Faltan ${points.filter(p => !p.checked).length} puntos por marcar`}</span>}</div>}
    {!readOnly && !editable && !remoteChanged && <div className="acciones-formulario">{saved.canReopen && initial.canReopen && <button disabled={busy} onClick={() => setTransition("reopen")}>Reabrir</button>}</div>}
    {transition && <ChecklistDialog title={transition === "complete" ? "Finalizar checklist" : "Reabrir checklist"} close={() => setTransition(null)}>
      <p>{transition === "complete" ? `¿Finalizar el checklist de ${saved.clientName}? Quedará en solo lectura.` : `¿Reabrir el checklist de ${saved.clientName}? Se borrará la fecha de finalizado.`}</p>
      <button type="button" onClick={() => setTransition(null)}>Cancelar</button>
      <button type="button" className="primario" onClick={() => {
        setTransition(null);
        if (transition === "complete") submit(true, true);
        else if (!readOnly && !remoteChanged && saved.canReopen && initial.canReopen && !busy) reopen.mutate();
      }}>{transition === "complete" ? "Confirmar finalización" : "Confirmar reapertura"}</button>
    </ChecklistDialog>}
    </section>{deleting && <ChecklistDialog title="Eliminar checklist" close={() => setDeleting(false)} busy={busy}><p>¿Eliminar el checklist de {saved.clientName}? Se conservará su historial.{dirty && " Los cambios locales sin guardar se descartarán."}</p><ErrorNotice error={remove.error} /><button disabled={busy} onClick={() => setDeleting(false)}>Cancelar</button><button className="peligro" disabled={busy} onClick={() => remove.mutate()}>Confirmar eliminación</button></ChecklistDialog>}</>;
}
