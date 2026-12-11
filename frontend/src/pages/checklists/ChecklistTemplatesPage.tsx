import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, Plus } from "lucide-react";
import { basePath, Breadcrumb, ErrorNotice, Loading, useTemplateKeys } from "./components";
import { templateDate, templateEnvironmentPolicyLabel } from "./templateAuthoringApi";
import { templateIndexQuery } from "./indexQueries";

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export default function ChecklistTemplatesPage() {
  const keys = useTemplateKeys(); const location = useLocation();
  const [search, setSearch] = useState("");
  const list = useQuery(templateIndexQuery(keys));
  const notice = typeof location.state?.templateNotice === "string" ? location.state.templateNotice : "";
  const visible = list.data?.items.filter(template => normalize(template.name).includes(normalize(search.trim()))) ?? [];

  return <><Breadcrumb /><section className="tarjeta">
    <header className="checklists-heading">
      <h1><ClipboardList aria-hidden="true" size={22} />Plantillas de checklist</h1>
      <label className="checklists-search"><span className="sr-only">Buscar plantilla</span><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar plantilla" /></label>
      <Link className="boton primario" to={`${basePath}/nueva`}><Plus size={16} aria-hidden="true" /> Nueva plantilla</Link>
    </header>
    {notice && <p className="alerta alerta-exito" role="status">{notice}</p>}
    {list.isPending ? <Loading /> : list.isError ? <><ErrorNotice error={list.error} /><button onClick={() => list.refetch()}>Reintentar</button></> : <>
      <div className="checklists-table"><table aria-label="Plantillas de checklist"><thead><tr>
        <th>Plantilla</th><th>Ambiente</th><th>Versión vigente</th><th>Checklists que la usan</th><th>Actualizada</th><th>Acciones</th>
      </tr></thead><tbody>{visible.map(template => <tr key={template.id}>
        <td>{template.name}</td><td>{templateEnvironmentPolicyLabel(template)}</td>
        <td>{template.currentVersion !== null ? `v${template.currentVersion}.0` : "Revisión pendiente"}</td><td>{template.uses}</td>
        <td>{templateDate(template.updatedAt ?? template.createdAt)}</td><td><Link aria-label={`Editar ${template.name}`} to={`${basePath}/${template.id}`}>Editar</Link></td>
      </tr>)}</tbody></table></div>
      {!list.data.items.length && <p>Aún no hay plantillas. Cree la primera con Nueva plantilla.</p>}
      {!!list.data.items.length && !visible.length && <p>No hay plantillas con esa búsqueda.</p>}
    </>}
  </section></>;
}
