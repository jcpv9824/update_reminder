import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { http, renderChecklist, resetHttp, templateId } from "./checklistTestHelpers";
import ImplementationChecklistsRoutes from "../pages/checklists/ImplementationChecklistsRoutes";
import { QueryClient } from "@tanstack/react-query";
import { checklistListFilters, updateDefaultChecklistList } from "../pages/checklists/ChecklistsPage";
import type { ChecklistList, ChecklistRow } from "../pages/checklists/types";
export const checklist = { id: "55555555-5555-4555-8555-555555555555", clientId: "66666666-6666-4666-8666-666666666666", clientName: "Cliente ERP", templateId, templateName: "Migración", versionNumber: 1, environment: "testing", status: "in_progress", ownerId: "user", ownerName: "Responsable", progress: 50, createdAt: "2026-11-26T03:00:00Z", completedAt: null, canEdit: true, canDelete: true };
beforeEach(() => { resetHttp(); localStorage.clear(); }); afterEach(cleanup);
describe("P01 · Checklists", () => {
  it("P3 actualiza resultados y conteos desde la respuesta, sin contar dos veces el mismo ID", () => {
    const qc = new QueryClient();
    const scope = ["implementation-checklists", "actor-qa"];
    const key = [...scope, "list", checklistListFilters];
    const row = { ...checklist, status: "in_progress", environment: "testing", progress: 100 } satisfies ChecklistRow;
    qc.setQueryData<ChecklistList>(key, { items: [], counts: { all: 0, inProgress: 0, completed: 0, ready: 0 }, total: 0, page: 1, pageSize: 20 });
    updateDefaultChecklistList(qc, scope, null, row);
    updateDefaultChecklistList(qc, scope, null, row);
    expect(qc.getQueryData(key)).toMatchObject({ items: [row], total: 1, counts: { all: 1, inProgress: 1, completed: 0, ready: 1 } });
    updateDefaultChecklistList(qc, scope, row, { ...row, status: "completed" });
    expect(qc.getQueryData(key)).toMatchObject({ total: 1, counts: { all: 1, inProgress: 0, completed: 1, ready: 0 } });
    void qc.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" });
    updateDefaultChecklistList(qc, scope, row, { ...row, status: "completed" });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  });
  it("CA-10 CA-36 lista fechas Bogotá, capacidad por fila y contadores; filtros se envían al servidor", async () => {
    http.get.mockResolvedValue({ items: [checklist, { ...checklist, id: "other", ownerName: "Otra persona", canEdit: false, canDelete: false, status: "completed", completedAt: "2026-11-27T03:00:00Z" }], counts: { all: 2, inProgress: 1, completed: 1 }, total: 2, page: 1, pageSize: 20 });
    renderChecklist(<ImplementationChecklistsRoutes />, "/implementacion/checklists", "/implementacion/checklists/*");
    expect(await screen.findByRole("tab", { name: "Todos (2)" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByText("25/11/2026")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: /Abrir checklist de/ })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: /Abrir checklist de/ })[0]).toHaveAttribute("href", `/implementacion/checklists/${checklist.id}`);
    expect(screen.queryByRole("button", { name: /Eliminar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Nuevo checklist/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Completados (1)" }));
    await waitFor(() => expect(http.get.mock.calls.some(([p]) => p.includes("status=completed"))).toBe(true));
  });
  it("C4 conserva tabla, conteos y Nuevo checklist mientras devuelve el filtro", async () => {
    const list = { items: [checklist], counts: { all: 1, inProgress: 1, completed: 0 }, total: 1, page: 1, pageSize: 20, availableTemplates: [] };
    let resolve!: (value: unknown) => void;
    http.get.mockResolvedValueOnce(list).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    renderChecklist(<ImplementationChecklistsRoutes />, "/implementacion/checklists", "/implementacion/checklists/*");
    await screen.findByText("Cliente ERP");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "asia" } });
    await waitFor(() => expect(http.get).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Cliente ERP")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Todos (1)" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Nuevo checklist" })).toBeInTheDocument();
    resolve({ ...list, items: [], total: 0 });
    expect(await screen.findByText("No se encontraron checklists para esta búsqueda.")).toBeInTheDocument();
  });
  it("CA-38 muestra Nuevo solo cuando API ofrece plantillas vigentes para crear", async () => {
    http.get.mockResolvedValue({ items: [], counts: { all: 0, inProgress: 0, completed: 0 }, total: 0, page: 1, pageSize: 20, availableTemplates: [] });
    renderChecklist(<ImplementationChecklistsRoutes />, "/implementacion/checklists", "/implementacion/checklists/*");
    expect(await screen.findByRole("link", { name: "Nuevo checklist" })).toHaveAttribute("href", "/implementacion/checklists/nuevo");
  });
});
