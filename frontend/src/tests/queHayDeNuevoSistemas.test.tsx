import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../api/client";
import { LiveWhatsNewPage } from "../pages/queHayDeNuevo/LivePages";
import { draftFromForm, formFromEntry, type EntryDto } from "../pages/queHayDeNuevo/contrato";
vi.mock("../api/client", () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ cargando: false, usuario: { id: "s", roles: ["custom"] } }) }));
const base = "/actualizaciones/que-hay-de-nuevo";
const author = { user: { id: "s", displayName: "Autora", email: "s@example.invalid" }, areas: ["desarrollo"], permissions: ["updates.whats_new.view", "updates.whats_new.author"], views: ["desarrollador"], defaultView: "desarrollador" };
const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Cambio documentado" }] }] };
const entry = { id: "draft", number: "QN-1", status: "borrador", canDelete: true, type: "nuevo", system: "sag_web", developer: author.user, clientName: "Cliente histórico", initialTesterId: null, whatChanged: doc, routes: [{ via: "barra_lateral", submenus: ["Ventas"], option: "Pedidos" }], requiredActions: [{ code: "validar", label: "Validar", detail: doc }], attachments: [], etag: '"v1"' };
function mount(path = `${base}/nueva`, detail: typeof entry = entry) {
  vi.mocked(api.get).mockImplementation(async url => url === "/whats-new/me" ? author : url === "/whats-new/entries/draft" ? detail : url.startsWith("/whats-new/entries?") ? { items: [detail], total: 1, page: 1, pageSize: 20 } : url.includes("required-actions") ? [{ code: "validar", label: "Validar" }] : []);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Routes><Route path={`${base}/*`} element={<LiveWhatsNewPage />} /></Routes></MemoryRouter></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("Novedades · sistemas y rutas", () => {
  it("muestra cuatro categorías y tres sistemas independientes, conservando Acción requerida", async () => {
    mount();
    await screen.findByRole("radio", { name: "Nuevo" });
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.getByRole("radio", { name: "Mejora o rediseño" })).toBeInTheDocument();
    for (const name of ["SAG Web", "SAG Clásico", "SAG Admin"]) expect(screen.getByRole("checkbox", { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Web" }));
    expect(screen.getByRole("combobox", { name: "Vía" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Admin" }));
    expect(screen.queryByRole("combobox", { name: "Vía" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Vía" })).toHaveValue("Barra de navegación");
    expect(screen.getByRole("checkbox", { name: "SAG Web" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Validar" })).toBeInTheDocument();
  });
  it("no descarta una vía libre al volver a seleccionar únicamente Web", async () => {
    mount();
    fireEvent.click(await screen.findByRole("checkbox", { name: "SAG Admin" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Vía" }), { target: { value: "Menú principal" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Admin" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Web" }));
    expect(screen.getByRole("combobox", { name: "Vía" })).toHaveValue("Menú principal");
    expect(screen.getByRole("option", { name: /Menú principal/ })).toBeInTheDocument();
  });
  it("conserva sistemas múltiples y vías de texto al leer y guardar, admitiendo DTO escalar histórico", () => {
    const current = { ...entry, systems: ["sag_clasico", "sag_admin"], routes: [{ via: "texto", viaText: "  Menú   de escritorio  ", submenus: ["Ventas"], option: "Pedidos" }] } as unknown as EntryDto;
    const form = formFromEntry(current);
    const payload = draftFromForm(form);
    expect(payload).toMatchObject({ systems: ["sag_clasico", "sag_admin"], routes: [{ via: "texto", viaText: "Menú de escritorio", submenus: ["Ventas"], option: "Pedidos" }] });
    expect(payload).not.toHaveProperty("system");
    expect(draftFromForm(formFromEntry(entry as unknown as EntryDto))).toHaveProperty("systems", ["sag_web"]);
  });
  it("normaliza el orden de sistemas y respeta un array vacío sobre el escalar histórico", () => {
    const form = formFromEntry(entry as unknown as EntryDto);
    expect(draftFromForm({ ...form, sistemas: ["sag_admin", "sag_web", "sag_clasico"] })).toHaveProperty("systems", ["sag_web", "sag_clasico", "sag_admin"]);
    expect(draftFromForm({ ...form, sistemas: [] })).toHaveProperty("systems", []);
  });
  it("un rediseño histórico selecciona la categoría fusionada sin perder su contenido", async () => {
    mount(`${base}/draft/editar`, { ...entry, type: "rediseno" });
    expect(await screen.findByRole("radio", { name: "Mejora o rediseño" })).toBeChecked();
  });
  it("Soporte inicial es opcional y su ausencia no bloquea publicar un Nuevo completo", async () => {
    mount(`${base}/draft/editar`);
    expect(await screen.findByRole("combobox", { name: "Asesor a cargo de las pruebas iniciales" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publicar a Soporte" })).toBeEnabled();
  });
  it("permite publicar sin acciones y al marcar una conserva el detalle vacío en el envío", async () => {
    const loaded = { ...entry, requiredActions: [], rounds: [], findings: [], log: [], participants: [], revisions: [], clientText: null };
    vi.mocked(api.put).mockResolvedValue({ ...loaded, etag: '"v2"' });
    vi.mocked(api.post).mockResolvedValue({ ...loaded, status: "sin_probar" });
    mount(`${base}/draft/editar`, loaded);
    expect(await screen.findByRole("group", { name: "5. Acción requerida" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publicar a Soporte" })).toBeEnabled();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Validar" }));
    expect(await screen.findByRole("textbox", { name: "Detalle de Validar" })).toBeInTheDocument();
    const publish = screen.getByRole("button", { name: "Publicar a Soporte" });
    expect(publish).toBeEnabled();
    fireEvent.click(publish);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/whats-new/entries/draft/draft",
      expect.objectContaining({ requiredActions: [{ actionCode: "validar", detail: null }] }), expect.anything()));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/whats-new/entries/draft/publish", {}, expect.anything()));
  });
  it("una Vía libre nueva no se publica como Web; una vacía se puede guardar como borrador", async () => {
    mount(`${base}/draft/editar`);
    fireEvent.click(await screen.findByRole("checkbox", { name: "SAG Admin" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Vía" }), { target: { value: "Menú de escritorio" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Admin" }));
    expect(screen.getByRole("button", { name: "Publicar a Soporte" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "SAG Admin" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Vía" }), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Publicar a Soporte" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Guardar borrador" })).toBeEnabled();
  });
  it("permite eliminar desde el índice solo si canDelete viene autorizado y confirma antes del DELETE", async () => {
    mount(base);
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar QN-1" }));
    expect(api.del).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Eliminar entrada" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar eliminación" }));
    await waitFor(() => expect(api.del).toHaveBeenCalledWith("/whats-new/entries/draft", { headers: { "If-Match": '"v1"' } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(vi.mocked(api.get).mock.calls.filter(([url]) => url.startsWith("/whats-new/entries?"))).toHaveLength(2);
  });
  it("no ofrece eliminar desde el índice si el API no lo autoriza", async () => {
    mount(base, { ...entry, canDelete: false });
    await screen.findByRole("link", { name: "Continuar QN-1" });
    expect(screen.queryByRole("button", { name: "Eliminar QN-1" })).not.toBeInTheDocument();
  });
});
