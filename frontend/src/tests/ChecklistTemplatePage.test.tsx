import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { conflict, http, renderChecklist, resetHttp, template, templateId, version } from "./checklistTestHelpers";
import ChecklistTemplatesRoutes from "../pages/checklists/ChecklistTemplatesRoutes";

const frozen = { ...version, id: "v1", number: 1, status: "frozen", publishedAt: "2026-11-26T03:00:00Z", publishedByName: "Ana" };
const current = { ...version, id: "v2", number: 2, status: "current" };
const editing = { ...version, id: "v3", number: 3 };
const mount = () => renderChecklist(<ChecklistTemplatesRoutes />, `/configuracion/checklists/${templateId}/versiones`);
beforeEach(resetHttp);
afterEach(cleanup);

describe("Historial de versiones de plantillas", () => {
  it("C5 lista versiones publicadas con su responsable y no muestra acciones del flujo de borradores", async () => {
    http.get.mockResolvedValue({ ...template, versions: [frozen, current, editing] });
    mount();
    expect(await screen.findByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("25/11/2026")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver puntos de la versión 1.0" })).toHaveAttribute("href", `/configuracion/checklists/${templateId}/versiones/1`);
    expect(screen.queryByRole("button", { name: /Publicar|Crear versión|Descartar|Retirar versión 2.0/ })).not.toBeInTheDocument();
    expect(screen.queryByText("v3.0")).not.toBeInTheDocument();
  });

  it("permite retirar una versión no vigente sin cambiar los checklists que la usan", async () => {
    http.get.mockResolvedValue({ ...template, versions: [{ ...frozen, uses: 1 }, current] });
    mount();
    expect(await screen.findByText("v1.0")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Retirar versión 1.0" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Los checklists asociados seguirán usando esta versión.");
  });

  it("CA-25 retira la versión histórica sin uso y sin reconstruir la vigente", async () => {
    http.get.mockResolvedValue({ ...template, versions: [frozen, current] });
    http.del.mockResolvedValue(undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Retirar versión 1.0" }));
    expect(http.del).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Retirar" }));
    await waitFor(() => expect(screen.queryByText("v1.0")).not.toBeInTheDocument());
    expect(await screen.findByRole("link", { name: "Ver puntos de la versión 2.0" })).toBeInTheDocument();
    expect(http.del).toHaveBeenCalledExactlyOnceWith(`/configuration/checklist-templates/${templateId}/versions/1`);
    expect(http.get).toHaveBeenCalledTimes(1);
  });

  it("un conflicto durante el retiro conserva el registro y muestra el error", async () => {
    http.get.mockResolvedValue({ ...template, versions: [frozen, current] });
    http.del.mockRejectedValue(conflict("in_use", "La versión está en uso."));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Retirar versión 1.0" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Retirar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("La versión está en uso.");
    expect(screen.getByText("v1.0")).toBeInTheDocument();
  });

  it("muestra el historial de acciones con responsable", async () => {
    http.get.mockResolvedValue({ items: [{ id: "1", action: "checklist_version_published", actorName: "Ana", createdAt: "2026-11-26T03:00:00Z" }] });
    renderChecklist(<ChecklistTemplatesRoutes />, `/configuracion/checklists/${templateId}/historial`);
    expect(await screen.findByText("Publicó una versión")).toBeInTheDocument();
    expect(screen.getByText("Ana")).toBeInTheDocument();
  });
});
