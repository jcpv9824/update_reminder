import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthContext";
import { checklistIndexQuery, checklistListFilters, initialChecklistFilters } from "./indexQueries";
import { ErrorNotice, Loading, useTemplateKeys } from "./components";
import { implementationPath } from "./ImplementationChecklistsRoutes";
import type { ChecklistList, ChecklistRow, Environment } from "./types";

export const environmentNames: Record<Environment, string> = { testing: "Pruebas", production: "Producción", demo: "Demostración" };
export const checklistDate = (value: string | null) => value ? new Date(value).toLocaleDateString("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
export type ChecklistFlash = { message: string; checklistId?: string };
export { checklistListFilters } from "./indexQueries";
const tabLabels = { "": "Todos", in_progress: "En progreso", ready: "Listos para finalizar", completed: "Completados" };

export function updateDefaultChecklistList(qc: QueryClient, keys: readonly unknown[], before: ChecklistRow | null, after: ChecklistRow | null) {
  const key = [...keys, "list", checklistListFilters];
  const wasInvalidated = qc.getQueryState(key)?.isInvalidated;
  void qc.cancelQueries({ queryKey: [...keys, "list"] }, { revert: false, silent: true });
  void qc.invalidateQueries({ queryKey: [...keys, "list"], refetchType: "none" });
  qc.setQueryData<ChecklistList>(key, old => {
    if (!old) return old;
    const id = after?.id ?? before?.id;
    // If a refetch already included this result, use that row as the prior
    // state so creation/transition totals aren't applied twice.
    const previous = old.items.find(row => row.id === id) ?? before;
    const delta = (matches: (row: ChecklistRow) => boolean) =>
      Number(!!after && matches(after)) - Number(!!previous && matches(previous));
    const totalDelta = delta(() => true);
    const items = old.items.filter(row => row.id !== id);
    if (after) items.unshift(after);
    return { ...old, items: items.slice(0, old.pageSize), total: Math.max(0, old.total + totalDelta),
      counts: { all: Math.max(0, old.counts.all + totalDelta),
        inProgress: Math.max(0, old.counts.inProgress + delta(row => row.status === "in_progress")),
        completed: Math.max(0, old.counts.completed + delta(row => row.status === "completed")),
        ready: Math.max(0, (old.counts.ready ?? 0) + delta(row => row.status === "in_progress" && row.progress === 100)) } };
  });
  // Deleting from a full first page can leave a gap. Only that case needs
  // to reload the default list to pull the first row of the following page.
  if (wasInvalidated || (!after && (qc.getQueryData<ChecklistList>(key)?.total ?? 0) > (qc.getQueryData<ChecklistList>(key)?.items.length ?? 0))) {
    void qc.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" });
  }
}

export default function ChecklistsPage() {
  const auth = useAuth(); const keys = useTemplateKeys(); const qc = useQueryClient();
  const navigate = useNavigate(); const location = useLocation();
  const [flash] = useState<ChecklistFlash | null>(() => location.state?.checklistFlash ?? null);
  const [highlight, setHighlight] = useState(flash?.checklistId);
  useEffect(() => {
    if (location.state?.checklistFlash) navigate(location.pathname + location.search, { replace: true });
  }, [location, navigate]);
  useEffect(() => { const id = window.setTimeout(() => setHighlight(undefined), 3500); return () => clearTimeout(id); }, []);
  const tabKey = `portal.checklists.tab.${!auth.cargando ? auth.usuario?.id : ""}`;
  const [filters, setFilters] = useState(() => initialChecklistFilters(!auth.cargando ? auth.usuario?.id ?? "" : "", !!flash));
  const [input, setInput] = useState("");
  useEffect(() => {
    const timeout = window.setTimeout(() => setFilters(old => old.q === input.trim() ? old : { ...old, q: input.trim(), page: 1 }), 200);
    return () => clearTimeout(timeout);
  }, [input]);
  const list = useQuery({ ...checklistIndexQuery(keys, filters), placeholderData: keepPreviousData });
  const counts = list.data?.counts;
  return <>
    <nav className="checklists-migas" aria-label="Migas de pan">Implementación › Checklists</nav>
    {flash && <p role="status" className="alerta alerta-exito">{flash.message}</p>}
    <section className="tarjeta" aria-busy={list.isFetching}>
      <header className="checklists-heading"><h1>Checklists</h1>
        {list.data?.availableTemplates !== undefined && <Link className="boton primario" to={`${implementationPath}/nuevo`} onClick={() => {
          if (list.data?.availableTemplates !== undefined && !list.isStale && !list.isPlaceholderData) qc.setQueryData([...keys, "create-options"],
            { availableTemplates: list.data.availableTemplates }, { updatedAt: list.dataUpdatedAt });
        }}>Nuevo checklist</Link>}
      </header>
      <div className="checklists-heading"><div role="tablist" aria-label="Estado del checklist">
        {Object.entries(tabLabels).map(([status, label], i) => <button key={status} role="tab" aria-selected={filters.status === status} onClick={() => {
          setFilters(old => ({ ...old, status, page: 1 })); try { localStorage.setItem(tabKey, status); } catch { /* unavailable */ }
        }}>{label} ({[counts?.all, counts?.inProgress, counts?.ready, counts?.completed][i] ?? 0})</button>)}
      </div><label className="checklists-search"><span className="sr-only">Buscar cliente o plantilla</span><input type="search" value={input} maxLength={100} onChange={e => setInput(e.target.value)} /></label>
      <label>Ambiente<select value={filters.environment} onChange={e => setFilters(old => ({ ...old, environment: e.target.value, page: 1 }))}>
        <option value="">Todos</option><option value="none">Sin ambiente</option>{Object.entries(environmentNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Responsable<select value={filters.ownerId} onChange={e => setFilters(old => ({ ...old, ownerId: e.target.value, page: 1 }))}>
        <option value="">Todos</option>{list.data?.owners?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></label></div>
      {list.isPending ? <Loading /> : list.error ? <><ErrorNotice error={list.error} /><button onClick={() => list.refetch()}>Reintentar</button></> : <>
        <div className="checklists-table"><table aria-label="Checklists"><thead><tr>
          {["Cliente", "Plantilla", "Ambiente", "Responsable", "Avance", "Pendiente", "Estado", "Actualizado", "Acciones"].map(label => <th key={label}>{label}</th>)}
        </tr></thead><tbody>{list.data.items.map(c => {
          const href = `${implementationPath}/${c.id}`;
          return <tr key={c.id} className={highlight === c.id ? "checklists-highlight" : undefined} onClick={e => {
            if (!e.defaultPrevented && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
              !(e.target instanceof Element && e.target.closest("a,button,input,select,textarea"))) navigate(href);
          }}><td>{c.clientName}</td><td>{c.templateName} · v{c.versionNumber}.0</td><td>{c.environment ? environmentNames[c.environment] : "—"}</td><td>{c.ownerName}</td>
            <td><progress max={100} value={c.progress} aria-label={`Avance de ${c.clientName}`} /> {c.checkedCount ?? 0} de {c.pointCount ?? 0}</td>
            <td>{c.status === "completed" ? "—" : c.progress === 100 ? "Listo para finalizar" : c.pendingTitle ?? "—"}</td>
            <td>{c.status === "completed" ? "Completado" : "En progreso"}</td><td>{checklistDate(c.updatedAt ?? c.createdAt)}</td>
            <td><Link to={href} aria-label={`Abrir checklist de ${c.clientName}`}>Abrir</Link></td></tr>;
        })}</tbody></table></div>
        {!list.data.items.length && <p>{filters.q || filters.environment || filters.ownerId || filters.status ? "No se encontraron checklists para esta búsqueda." : "Aún no hay checklists. Cree el primero con Nuevo checklist."}</p>}
        <div className="checklists-heading">
          <button disabled={list.isPlaceholderData || filters.page <= 1} onClick={() => setFilters(f => ({ ...f, page: f.page - 1 }))}>Anterior</button>
          <span role="status">Página {list.data.page} · {list.data.total} resultados</span>
          <button disabled={list.isPlaceholderData || filters.page * list.data.pageSize >= list.data.total} onClick={() => setFilters(f => ({ ...f, page: f.page + 1 }))}>Siguiente</button>
        </div>
      </>}
    </section>
  </>;
}
