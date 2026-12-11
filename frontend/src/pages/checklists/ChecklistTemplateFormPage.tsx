import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { basePath, Breadcrumb, ChecklistDialog, ErrorNotice, Loading, useTemplateKeys } from "./components";
import { templateAuthoringApi, templateEnvironments, type AuthoredTemplate, type AuthoredTemplateDetail, type TemplateDefinition } from "./templateAuthoringApi";
import type { TemplateEnvironment, TemplateEnvironmentMode, TemplateEnvironmentPolicy } from "./types";
import "./checklist-template-form.css";

const environmentModes = [
  ["fixed", "Ambiente fijo"],
  ["ask", "Escoger el ambiente al crear el checklist"],
  ["none", "Sin ambiente"],
] as const;
type DraftPoint = { key: string; title: string; detail: string; detailsOpen: boolean };
type Draft = { name: string; environment: TemplateEnvironment | ""; environmentMode: TemplateEnvironmentMode; points: DraftPoint[] };
const newPoint = (title = ""): DraftPoint => ({ key: crypto.randomUUID(), title, detail: "", detailsOpen: false });
function initialDraft(loaded?: AuthoredTemplateDetail): Draft {
  const points = [...(loaded?.currentPoints ?? [])]
    .sort((a, b) => a.position - b.position)
    .map(({ id, title, detail }) => ({ key: id, title, detail: detail ?? "", detailsOpen: !!detail }));
  return { name: loaded?.name ?? "", environment: loaded?.environment ?? "", environmentMode: loaded?.environmentMode ?? "none", points: points.length ? points : [newPoint()] };
}
function serialize(draft: Draft) {
  return JSON.stringify([draft.name, draft.environment, draft.environmentMode, draft.points.map(({ title, detail }) => [title, detail])]);
}

export default function ChecklistTemplateFormPage() {
  const { templateId } = useParams(); const keys = useTemplateKeys();
  const detail = useQuery({ queryKey: [...keys, "template", templateId], queryFn: () => templateAuthoringApi.detail(templateId!), enabled: !!templateId });
  if (!templateId) return <TemplateForm key="new" />;
  if (detail.isPending) return <Loading />;
  if (detail.isError) return <><ErrorNotice error={detail.error} /><button onClick={() => detail.refetch()}>Reintentar</button></>;
  return <TemplateForm key={templateId} loaded={detail.data} />;
}

function TemplateForm({ loaded }: { loaded?: AuthoredTemplateDetail }) {
  const keys = useTemplateKeys(); const queryClient = useQueryClient();
  const navigate = useNavigate(); const location = useLocation();
  const formId = useId();
  const [draft, setDraft] = useState(() => initialDraft(loaded));
  const [baseline] = useState(() => serialize(draft));
  const [originalRevision] = useState(loaded?.rowVersion);
  const [problem, setProblem] = useState("");
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const bypass = useRef(false);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const dragged = useRef<string | null>(null);
  const [focusPoint, setFocusPoint] = useState<string | null>(null);
  const dirty = serialize(draft) !== baseline;
  const listKey = [...keys, "list"];

  useEffect(() => {
    if (!focusPoint) return;
    inputRefs.current.get(focusPoint)?.focus();
    setFocusPoint(null);
  }, [focusPoint, draft.points]);

  const save = useMutation({
    mutationFn: (body: TemplateDefinition) => loaded ? templateAuthoringApi.update(loaded.id, { ...body, rowVersion: originalRevision! }) : templateAuthoringApi.create(body),
    onSuccess: async row => {
      bypass.current = true;
      await queryClient.cancelQueries({ queryKey: listKey, exact: true });
      queryClient.setQueryData<{ items: AuthoredTemplate[] }>(listKey, current => current && ({
        items: [...current.items.filter(t => t.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name, "es")),
      }));
      void queryClient.invalidateQueries({ queryKey: [...keys, "template", row.id], refetchType: "none" });
      // A newly published version or changed policy must be resolved before
      // accepting another create form. Do not reload the template list.
      void queryClient.invalidateQueries({ queryKey: ["implementation-checklists"], refetchType: "none",
        predicate: ({ queryKey }) => queryKey[2] === "list" || queryKey[2] === "create-options" });
      const version = `v${row.currentVersion}.0`;
      navigate(basePath, { replace: true, state: { templateNotice: loaded
        ? `Plantilla «${row.name}» actualizada: versión ${row.currentVersion}.0 vigente`
        : `Plantilla «${row.name}» creada y publicada (${version})` } });
    },
  });

  function requestLeave(destination: () => void) {
    if (save.isPending) return;
    if (!dirty) destination();
    else setLeave(() => destination);
  }

  useEffect(() => {
    if (!dirty && !save.isPending) return;
    const currentIndex: unknown = window.history.state?.idx;
    let restoring = false;
    const unload = (event: BeforeUnloadEvent) => {
      if (bypass.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      if (bypass.current || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.download || (link.target && link.target !== "_self")) return;
      const target = new URL(link.href, window.location.href);
      if (target.origin !== window.location.origin || (target.pathname === location.pathname && target.search === location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!save.isPending) setLeave(() => () => navigate(`${target.pathname}${target.search}${target.hash}`));
    };
    const pop = (event: PopStateEvent) => {
      if (bypass.current) return;
      if (restoring) { restoring = false; return; }
      const next: unknown = event.state?.idx;
      if (typeof next !== "number" || typeof currentIndex !== "number" || currentIndex === next) return;
      restoring = true;
      event.stopImmediatePropagation();
      window.history.go(currentIndex - next);
      if (!save.isPending) setLeave(() => () => navigate(next - currentIndex));
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    window.addEventListener("popstate", pop, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
      window.removeEventListener("popstate", pop, true);
    };
  }, [dirty, location.pathname, location.search, navigate, save.isPending]);

  function amendPoint(key: string, patch: Partial<DraftPoint>) {
    setDraft(current => ({ ...current, points: current.points.map(point => point.key === key ? { ...point, ...patch } : point) }));
  }
  function insertAfter(index: number) {
    if (draft.points.length >= 100) return setProblem("La versión admite hasta 100 puntos.");
    const point = newPoint();
    setDraft(current => ({ ...current, points: [...current.points.slice(0, index + 1), point, ...current.points.slice(index + 1)] }));
    setFocusPoint(point.key);
  }
  function pasteTitles(event: React.ClipboardEvent<HTMLInputElement>, index: number) {
    const value = event.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(value)) return;
    const titles = value.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    if (!titles.length) return;
    event.preventDefault();
    if (draft.points.length - 1 + titles.length > 100 || titles.some(title => title.length > 200)) {
      setProblem("La lista pegada supera el límite de 100 puntos o 200 caracteres por título.");
      return;
    }
    const rows = [{ ...draft.points[index], title: titles[0] }, ...titles.slice(1).map(newPoint)];
    setDraft(current => ({ ...current, points: [...current.points.slice(0, index), ...rows, ...current.points.slice(index + 1)] }));
    setFocusPoint(rows.at(-1)!.key);
    setProblem("");
  }
  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || to >= draft.points.length) return;
    setDraft(current => {
      const points = [...current.points];
      const [point] = points.splice(from, 1);
      points.splice(to, 0, point);
      return { ...current, points };
    });
  }
  function removePoint(index: number) {
    const points = draft.points.filter((_, i) => i !== index);
    if (!points.length) points.push(newPoint());
    setDraft(current => ({ ...current, points }));
    setFocusPoint(points[Math.min(index, points.length - 1)].key);
  }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (save.isPending) return; setProblem("");
    if (!draft.name.trim()) return setProblem("Escriba el nombre de la plantilla.");
    if (draft.environmentMode === "fixed" && !draft.environment) return setProblem("Seleccione el ambiente fijo.");
    if (draft.points.some(point => !point.title.trim())) return setProblem("Escriba el título de cada punto. Se necesita al menos un punto.");
    const policy: TemplateEnvironmentPolicy = draft.environmentMode === "fixed"
      ? { environmentMode: "fixed", environment: draft.environment as TemplateEnvironment }
      : { environmentMode: draft.environmentMode, environment: null };
    save.mutate({ name: draft.name.trim(), ...policy,
      points: draft.points.map(point => ({ title: point.title.trim(), detail: point.detail.trim() || null })) });
  }

  return <><Breadcrumb><span>{loaded ? "Editar plantilla" : "Nueva plantilla"}</span></Breadcrumb>
    <section className="tarjeta">
      <header className="checklists-heading"><h1>{loaded ? "Editar plantilla" : "Nueva plantilla"}</h1>
        {loaded && <Link to={`${basePath}/${loaded.id}/versiones`}>Ver versiones</Link>}
        {loaded && <Link to={`${basePath}/${loaded.id}/historial`}>Historial</Link>}
      </header>
      <form className="checklist-template-form" onSubmit={submit} noValidate>
        <fieldset disabled={save.isPending}>
          <label htmlFor={`${formId}-name`}>Nombre *</label>
          <input id={`${formId}-name`} maxLength={150} required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
          <fieldset className="checklist-template-environments" aria-describedby={`${formId}-help`}>
            <legend>Ambiente del checklist</legend>
            {environmentModes.map(([id, label]) => <label key={id} className="checklist-template-choice">
              <input type="radio" name={`${formId}-environment-mode`} value={id} checked={id === draft.environmentMode}
                onChange={() => setDraft({ ...draft, environmentMode: id, environment: "" })} />{label}
            </label>)}
          </fieldset>
          {draft.environmentMode === "fixed" && <div>
            <label htmlFor={`${formId}-fixed-environment`}>Ambiente fijo *</label>
            <select id={`${formId}-fixed-environment`} required value={draft.environment}
              onChange={event => setDraft({ ...draft, environment: event.target.value as TemplateEnvironment | "" })}>
              <option value="">Seleccione…</option>
              {templateEnvironments.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>}
          <ul id={`${formId}-help`} className="texto-ayuda">
            <li><strong>Ambiente fijo:</strong> todos los checklists de esta plantilla son del mismo ambiente (por ejemplo, una puesta en marcha siempre es en Producción).</li>
            <li><strong>Escoger al crear:</strong> la plantilla se usa en varios ambientes; el Portal pedirá el ambiente cada vez que se cree un checklist.</li>
            <li><strong>Sin ambiente:</strong> la plantilla no depende del ambiente (por ejemplo, una capacitación).</li>
          </ul>
          <h2>Puntos</h2>
          <p className="texto-ayuda">Pulse Enter para insertar otro punto. Puede pegar varios renglones o reordenar los puntos con el asa o los botones.</p>
          <ol className="checklists-points">{draft.points.map((point, index) => {
            const titleId = `${formId}-title-${point.key}`; const detailId = `${formId}-detail-${point.key}`;
            return <li key={point.key} onDragOver={event => event.preventDefault()} onDrop={event => {
              if (!dragged.current) return;
              event.preventDefault();
              move(draft.points.findIndex(p => p.key === dragged.current), index);
              dragged.current = null;
            }}>
              <span className="checklists-grip" draggable onDragEnd={() => { dragged.current = null; }} onDragStart={event => {
                dragged.current = point.key;
                event.dataTransfer.setData("text/plain", point.key);
                event.dataTransfer.effectAllowed = "move";
              }} aria-hidden="true"><GripVertical size={18} /></span>
              <span className="checklists-position" aria-hidden="true">{index + 1}.</span>
              <div className="checklists-point-content"><label className="sr-only" htmlFor={titleId}>Título del punto {index + 1} *</label>
                <input id={titleId} ref={input => { if (input) inputRefs.current.set(point.key, input); else inputRefs.current.delete(point.key); }}
                  value={point.title} required maxLength={200} placeholder="Título *" onChange={event => amendPoint(point.key, { title: event.target.value })}
                  onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); insertAfter(index); } }}
                  onPaste={event => pasteTitles(event, index)} />
                <button className="checklist-template-detail-toggle" type="button" aria-expanded={point.detailsOpen} aria-controls={detailId} onClick={() => amendPoint(point.key, { detailsOpen: !point.detailsOpen })}>{point.detailsOpen ? "− Detalle" : "+ Detalle"}</button>
                <div id={detailId} hidden={!point.detailsOpen}><label className="sr-only" htmlFor={`${detailId}-text`}>Detalle del punto {index + 1}</label>
                  <textarea id={`${detailId}-text`} maxLength={1000} rows={2} value={point.detail} onChange={event => amendPoint(point.key, { detail: event.target.value })} /></div>
              </div>
              <div className="checklists-point-actions">
                <button type="button" aria-label={`Subir punto ${index + 1}`} disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp size={16} aria-hidden="true" /></button>
                <button type="button" aria-label={`Bajar punto ${index + 1}`} disabled={index === draft.points.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={16} aria-hidden="true" /></button>
                <button type="button" aria-label={`Quitar punto ${index + 1}`} onClick={() => removePoint(index)}><Trash2 size={16} aria-hidden="true" /></button>
              </div>
            </li>;
          })}</ol>
          <button type="button" disabled={draft.points.length >= 100} onClick={() => insertAfter(draft.points.length - 1)}>Agregar punto</button>
        </fieldset>
        {loaded && <p className="texto-ayuda">Los checklists ya creados siguen con la versión con la que se crearon; los nuevos usan la vigente.</p>}
        <p className="texto-ayuda">Los cambios no se guardan solos.</p>
        {problem && <p className="alerta alerta-error" role="alert">{problem}</p>}<ErrorNotice error={save.error} />
        <div className="acciones-formulario"><button type="button" disabled={save.isPending} onClick={() => requestLeave(() => navigate(basePath))}>Cancelar</button>
          <button className="primario" disabled={save.isPending}>{save.isPending ? "Guardando…" : "Guardar"}</button>
        </div>
      </form>
    </section>
    {leave && <ChecklistDialog title="Cambios sin guardar" close={() => setLeave(null)}>
      <p>Tiene cambios sin guardar. ¿Salir sin guardar?</p>
      <div className="acciones-formulario"><button type="button" data-autofocus onClick={() => setLeave(null)}>Seguir editando</button>
        <button type="button" className="peligro" onClick={() => { bypass.current = true; setLeave(null); leave(); }}>Salir sin guardar</button>
      </div>
    </ChecklistDialog>}
  </>;
}
