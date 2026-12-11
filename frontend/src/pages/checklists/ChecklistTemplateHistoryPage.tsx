import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { basePath, Breadcrumb, ErrorNotice, Loading, useTemplateKeys } from "./components";
import { templateAuthoringApi } from "./templateAuthoringApi";

const labels: Record<string, string> = {
  checklist_template_created: "Creó la plantilla",
  checklist_template_edited: "Editó la plantilla",
  checklist_template_updated: "Editó la plantilla",
  checklist_template_version_published: "Publicó una versión",
  checklist_template_version_retired: "Retiró una versión",
  checklist_version_published: "Publicó una versión",
  checklist_version_retired: "Retiró una versión",
  checklist_version_deleted: "Retiró una versión",
};
export default function ChecklistTemplateHistoryPage() {
  const { templateId = "" } = useParams(); const keys = useTemplateKeys();
  const history = useQuery({ queryKey: [...keys, "history", templateId], queryFn: () => templateAuthoringApi.history(templateId) });
  return <><Breadcrumb><Link to={`${basePath}/${templateId}`}>Plantilla</Link> › Historial</Breadcrumb>
    <section className="tarjeta"><header className="checklists-heading"><h1>Historial de la plantilla</h1><Link to={`${basePath}/${templateId}`}>Volver a la plantilla</Link></header>
      {history.isPending ? <Loading /> : history.isError ? <><ErrorNotice error={history.error} /><button onClick={() => history.refetch()}>Reintentar</button></> :
        history.data.items.length ? <div className="checklists-table"><table aria-label="Historial de la plantilla">
          <thead><tr><th>Acción</th><th>Quién</th><th>Cuándo</th></tr></thead>
          <tbody>{history.data.items.map(item => <tr key={item.id}><td>{labels[item.action] ?? "Cambio en la plantilla"}</td><td>{item.actorName ?? "—"}</td>
            <td>{new Date(item.createdAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}</td></tr>)}</tbody>
        </table></div> : <p>Aún no hay movimientos registrados.</p>}
    </section></>;
}
