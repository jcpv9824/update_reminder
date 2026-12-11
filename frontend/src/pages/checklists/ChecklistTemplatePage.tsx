import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { templatesApi } from "./api";
import { basePath, Breadcrumb, ChecklistDialog, ErrorNotice, Loading, useTemplateKeys } from "./components";
import { templateAuthoringApi, templateDate, type AuthoredTemplateDetail, type AuthoredVersion } from "./templateAuthoringApi";

export default function ChecklistTemplatePage() {
  const { templateId = "" } = useParams(); const keys = useTemplateKeys(); const qc = useQueryClient();
  const detailKey = [...keys, "template", templateId];
  const detail = useQuery({ queryKey: detailKey, queryFn: () => templateAuthoringApi.detail(templateId) });
  const [retiring, setRetiring] = useState<AuthoredVersion | null>(null);
  const retire = useMutation({
    mutationFn: (number: number) => templatesApi.removeVersion(templateId, number),
    onSuccess: async (_, number) => {
      await qc.cancelQueries({ queryKey: detailKey, exact: true });
      qc.setQueryData<AuthoredTemplateDetail>(detailKey, current => current && ({ ...current, versions: current.versions.filter(v => v.number !== number) }));
      void qc.invalidateQueries({ queryKey: [...keys, "history", templateId], refetchType: "none" });
      setRetiring(null);
    },
  });
  if (detail.isPending) return <Loading />;
  if (detail.isError) return <><ErrorNotice error={detail.error} /><button onClick={() => detail.refetch()}>Reintentar</button></>;
  const versions = [...detail.data.versions].filter(v => v.status !== "editing").sort((a, b) => b.number - a.number);
  return <><Breadcrumb><Link to={`${basePath}/${templateId}`}>{detail.data.name}</Link> › Versiones</Breadcrumb>
    <section className="tarjeta">
      <header className="checklists-heading"><h1>Versiones de {detail.data.name}</h1><Link to={`${basePath}/${templateId}`}>Volver a la plantilla</Link></header>
      {!versions.length ? <p>No hay versiones publicadas.</p> : <div className="checklists-table"><table aria-label="Versiones publicadas">
        <thead><tr><th>Versión</th><th>Publicada</th><th>Publicada por</th><th>Checklists que la usan</th><th>Acciones</th></tr></thead>
        <tbody>{versions.map(version => <tr key={version.id}><td>v{version.number}.0{version.status === "current" ? " · Vigente" : ""}</td>
          <td>{templateDate(version.publishedAt)}</td><td>{version.publishedByName ?? "—"}</td><td>{version.uses}</td>
          <td><Link aria-label={`Ver puntos de la versión ${version.number}.0`} to={`${basePath}/${templateId}/versiones/${version.number}`}>Ver puntos</Link>
            {version.status === "frozen" && <button className="checklists-row-action" onClick={() => {
              retire.reset(); setRetiring(version);
            }}>Retirar versión {version.number}.0</button>}
          </td></tr>)}</tbody>
      </table></div>}
    </section>
    {retiring && <ChecklistDialog title={`Retirar versión ${retiring.number}.0`} close={() => setRetiring(null)} busy={retire.isPending}>
      <p>¿Retirar la versión {retiring.number}.0? Se conserva su historial. Los checklists asociados seguirán usando esta versión.</p>
      <ErrorNotice error={retire.error} />
      <div className="acciones-formulario"><button disabled={retire.isPending} onClick={() => setRetiring(null)}>Cancelar</button>
        <button className="peligro" disabled={retire.isPending} onClick={() => retire.mutate(retiring.number)}>Retirar</button>
      </div>
    </ChecklistDialog>}
  </>;
}
