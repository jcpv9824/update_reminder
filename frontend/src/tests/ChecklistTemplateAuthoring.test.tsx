import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { http, renderChecklist, resetHttp, template, templateId } from "./checklistTestHelpers";
import ChecklistTemplatesRoutes from "../pages/checklists/ChecklistTemplatesRoutes";

const summary = { ...template, currentVersion: 1, environmentMode: "fixed", environment: "production",
  updatedAt: template.createdAt, rowVersion: "AAAAAAAAAAE=" };

beforeEach(resetHttp);
afterEach(cleanup);
const loaded = { timeout: 5000 };

describe("Nuevo flujo de plantillas de Checklists", () => {
  it("A1 pega varias líneas, crea puntos con Enter y vuelve al índice sin GET posterior", async () => {
    http.get.mockResolvedValueOnce({ items: [] });
    http.post.mockResolvedValue(summary);
    renderChecklist(<ChecklistTemplatesRoutes />);
    await screen.findByText(/Aún no hay plantillas/, {}, loaded);
    fireEvent.click(screen.getByRole("link", { name: "Nueva plantilla" }));
    fireEvent.change(await screen.findByLabelText("Nombre *", {}, loaded), { target: { value: "Migración" } });
    expect(screen.getByRole("radio", { name: "Sin ambiente" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Ambiente fijo" }));
    expect(screen.getByLabelText("Ambiente fijo *")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Ambiente fijo *"), { target: { value: "production" } });
    fireEvent.paste(screen.getByLabelText("Título del punto 1 *"), { clipboardData: { getData: () => "Verificar acceso\r\nValidar los datos" } });
    const second = screen.getByLabelText("Título del punto 2 *");
    expect(second).toHaveValue("Validar los datos");
    fireEvent.keyDown(second, { key: "Enter" });
    expect(screen.getByLabelText("Título del punto 3 *")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Título del punto 3 *"), { target: { value: "Confirmar" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Plantilla «Migración» creada y publicada (v1.0)", {}, loaded)).toHaveAttribute("role", "status");
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledExactlyOnceWith("/configuration/checklist-templates", { name: "Migración", environmentMode: "fixed", environment: "production", points: [
      { title: "Verificar acceso", detail: null }, { title: "Validar los datos", detail: null }, { title: "Confirmar", detail: null },
    ] });
  });

  it.each(["none", "ask"])("D7 guarda %s sin pedir un ambiente fijo", async environmentMode => {
    http.get.mockResolvedValue({ items: [] });
    http.post.mockResolvedValue({ ...summary, environmentMode, environment: null });
    renderChecklist(<ChecklistTemplatesRoutes />, "/configuracion/checklists/nueva");
    fireEvent.change(await screen.findByLabelText("Nombre *"), { target: { value: "Migración" } });
    if (environmentMode === "ask") fireEvent.click(screen.getByRole("radio", { name: "Escoger el ambiente al crear el checklist" }));
    expect(screen.queryByLabelText("Ambiente fijo *")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Título del punto 1 *"), { target: { value: "Verificar" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await screen.findByText(/creada y publicada/, {}, loaded);
    expect(http.post).toHaveBeenCalledExactlyOnceWith("/configuration/checklist-templates", { name: "Migración", environmentMode, environment: null, points: [{ title: "Verificar", detail: null }] });
  });

  it("A6 abre el modal del Portal al cancelar una plantilla con cambios y no guarda", async () => {
    http.get.mockResolvedValue({ items: [] });
    renderChecklist(<ChecklistTemplatesRoutes />, "/configuracion/checklists/nueva");
    fireEvent.change(await screen.findByLabelText("Nombre *"), { target: { value: "Sin guardar" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Tiene cambios sin guardar. ¿Salir sin guardar?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Seguir editando" }));
    expect(screen.getByLabelText("Nombre *")).toHaveValue("Sin guardar");
    expect(http.post).not.toHaveBeenCalled();
  });

  it("A4 P9 usa la fila del PUT al volver al listado sin volver a pedirlo", async () => {
    http.get.mockImplementation(async path => path.endsWith(templateId)
      ? { ...summary, currentPoints: [{ id: "point-1", position: 1, title: "Original", detail: null }] }
      : { items: [summary] });
    http.put.mockResolvedValue({ ...summary, currentVersion: 2 });
    renderChecklist(<ChecklistTemplatesRoutes />);
    fireEvent.click(await screen.findByRole("link", { name: "Editar Migración" }));
    fireEvent.change(await screen.findByLabelText("Título del punto 1 *"), { target: { value: "Nuevo título" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Plantilla «Migración» actualizada: versión 2.0 vigente")).toHaveAttribute("role", "status");
    expect(http.put).toHaveBeenCalledExactlyOnceWith(`/configuration/checklist-templates/${templateId}`, {
      name: "Migración", environmentMode: "fixed", environment: "production", rowVersion: summary.rowVersion,
      points: [{ title: "Nuevo título", detail: null }],
    });
    expect(await screen.findByText("v2.0")).toBeInTheDocument();
    expect(http.get.mock.calls.filter(([path]) => path === "/configuration/checklist-templates")).toHaveLength(1);
  });
});
