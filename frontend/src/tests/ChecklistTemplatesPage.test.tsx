import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { http, renderChecklist, resetHttp, template } from "./checklistTestHelpers";
import ChecklistTemplatesRoutes from "../pages/checklists/ChecklistTemplatesRoutes";

beforeEach(resetHttp);
afterEach(cleanup);

describe("Listado de plantillas", () => {
  it("D7 muestra el modo de ambiente junto con una sola acción Editar", async () => {
    http.get.mockResolvedValue({ items: [{ ...template, environmentMode: "fixed", environment: "test" },
      { ...template, id: "ask", name: "Variable", environmentMode: "ask", environment: null },
      { ...template, id: "none", name: "Capacitación", environmentMode: "none", environment: null }] });
    renderChecklist(<ChecklistTemplatesRoutes />);
    expect(await screen.findByText("Migración")).toBeInTheDocument();
    expect(screen.getByText("Pruebas (fijo)")).toBeInTheDocument();
    expect(screen.getByText("Se escoge al crear")).toBeInTheDocument();
    expect(screen.getByText("Sin ambiente")).toBeInTheDocument();
    expect(screen.queryByText("(por revisar)")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Editar Migración" })).toHaveAttribute("href", `/configuracion/checklists/${template.id}`);
    expect(screen.getByRole("link", { name: "Nueva plantilla" })).toHaveAttribute("href", "/configuracion/checklists/nueva");
    expect(screen.queryByRole("button", { name: /Eliminar plantilla/ })).not.toBeInTheDocument();
  });

  it("CA-33 filtra localmente sin distinguir tildes", async () => {
    http.get.mockResolvedValue({ items: [template] });
    renderChecklist(<ChecklistTemplatesRoutes />);
    await screen.findByText("Migración");
    const input = screen.getByRole("searchbox", { name: "Buscar plantilla" });
    fireEvent.change(input, { target: { value: "migracion" } });
    expect(screen.getByText("Migración")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "otra" } });
    expect(screen.queryByText("Migración")).not.toBeInTheDocument();
    expect(http.get).toHaveBeenCalledTimes(1);
  });
});
