import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { templatesApi } from "./api";
import { basePath, Breadcrumb, ErrorNotice, Loading, Status, useTemplateKeys } from "./components";

export default function ChecklistVersionPage() {
  const { templateId = "", number = "" } = useParams(); const keys = useTemplateKeys();
  const numberValue = Number(number);
  const valid = /^[1-9][0-9]*$/.test(number) && numberValue <= 2147483647;
  const detail = useQuery({ queryKey: [...keys, "version", templateId, number], queryFn: () => templatesApi.version(templateId, numberValue), enabled: valid });
  if (!valid) return <p role="alert">El número de versión no es válido.</p>;
  if (detail.isPending) return <Loading />;
  if (detail.isError) return <><ErrorNotice error={detail.error} /><button onClick={() => detail.refetch()}>Reintentar</button></>;
  const version = detail.data;
  return <><Breadcrumb><Link to={`${basePath}/${templateId}/versiones`}>Versiones de {version.templateName}</Link> › v{version.number}.0</Breadcrumb>
    <section className="tarjeta">
      <header className="checklists-heading"><h1>Puntos de la versión {version.number}.0</h1><Status status={version.status} /></header>
      <p className="texto-ayuda">Solo lectura. Para cambiar puntos, edite la plantilla.</p>
      <ol className="checklists-points">{[...version.points].sort((a, b) => a.position - b.position).map(point => <li key={point.id}>
        <span className="checklists-position" aria-hidden="true">{point.position}.</span>
        <div><strong>{point.title}</strong>{point.detail && <p className="checklists-point-detail">{point.detail}</p>}</div>
      </li>)}</ol>
      {!version.points.length && <p>No hay puntos en esta versión.</p>}
      <Link to={`${basePath}/${templateId}/versiones`}>Volver a versiones</Link>
    </section>
  </>;
}
