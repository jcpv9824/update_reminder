import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { http, renderChecklist, resetHttp, templateId, version } from "./checklistTestHelpers";
import ChecklistTemplatesRoutes from "../pages/checklists/ChecklistTemplatesRoutes";

beforeEach(resetHttp);
afterEach(cleanup);

describe("Puntos de versión · solo lectura", () => {
  const base = `/configuracion/checklists/${templateId}/versiones`;

  it.each(["frozen", "current", "editing"])("no autoriza la edición directa de puntos en estado %s", async status => {
    http.get.mockResolvedValue({ ...version, status });
    renderChecklist(<ChecklistTemplatesRoutes />, `${base}/2`);
    expect(await screen.findByRole("heading", { name: "Puntos de la versión 2.0" })).toBeInTheDocument();
    expect(screen.getByText("Primer punto")).toBeInTheDocument();
    expect(screen.getByText("Detalle")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Guardar/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver a versiones" })).toHaveAttribute("href", base);
  });

  it("rechaza una versión inválida antes de consultar", () => {
    renderChecklist(<ChecklistTemplatesRoutes />, `${base}/-1`);
    expect(screen.getByRole("alert")).toHaveTextContent("El número de versión no es válido.");
    expect(http.get).not.toHaveBeenCalled();
  });
});
