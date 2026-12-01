import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { LiveWhatsNewPage } from "../pages/queHayDeNuevo/LivePages";
import { instalarPolyfillsEditor } from "./queHayDeNuevoHelpers";

vi.mock("../api/client", () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), getBlob: vi.fn(), postForm: vi.fn() } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ cargando: false, usuario: { id: "dev", roles: [], displayName: "Desarrollo" } }) }));

beforeAll(instalarPolyfillsEditor);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("no crea ningún borrador al pegar, conserva la imagen tras un fallo y usa el mismo borrador e idempotencia al guardar de nuevo", async () => {
  const OriginalURL = URL;
  vi.stubGlobal("URL", class extends OriginalURL {
    static createObjectURL = () => "blob:http://localhost/fixture";
    static revokeObjectURL = () => {};
  });
  const developer = { id: "dev", displayName: "Desarrollo" };
  const stored = { id: "pending-image-draft", number: "QHN-1", status: "borrador", developer, etag: '"v1"',
    type: null, system: null, clientName: null, routes: [], whatChanged: null, requiredActions: [], attachments: [] };
  vi.mocked(api.get).mockImplementation(async path => path === "/whats-new/me"
    ? { user: developer, areas: ["desarrollo"], permissions: ["updates.whats_new.view", "updates.whats_new.author"],
      views: ["desarrollador"], defaultView: "desarrollador", storageAvailable: true } : []);
  vi.mocked(api.post).mockResolvedValue(stored);
  vi.mocked(api.put).mockResolvedValue({ ...stored, etag: '"v2"' });
  const file = new File(["fixture"], "local.png", { type: "image/png" });
  const fileId = "11111111-1111-4111-8111-111111111111";
  vi.mocked(api.postForm).mockRejectedValueOnce(new Error("Error de carga"))
    .mockResolvedValueOnce({ fileId, name: file.name, mime: file.type, bytes: file.size });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/actualizaciones/que-hay-de-nuevo/nueva"]}>
    <Routes><Route path="/actualizaciones/que-hay-de-nuevo/*" element={<LiveWhatsNewPage />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
  const textbox = await screen.findByRole("textbox", { name: /Qué cambió/ }) as HTMLElement & { editor: Editor };
  act(() => { textbox.editor.commands.insertContent("Texto previo"); });
  fireEvent.paste(textbox, { clipboardData: { files: [file], getData: () => "" } });
  await waitFor(() => expect(screen.getAllByRole("img", { name: "local.png" }).length).toBeGreaterThan(0));
  expect(api.post).not.toHaveBeenCalled();
  expect(api.postForm).not.toHaveBeenCalled();
  const save = screen.getByRole("button", { name: "Guardar borrador" });
  fireEvent.click(save);
  expect(await screen.findByText("Error de carga")).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: "local.png" }).length).toBeGreaterThan(0);
  expect(JSON.stringify(vi.mocked(api.post).mock.calls[0][1])).not.toContain("inlineImage");
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.click(save);
  await screen.findByText("Borrador guardado.");
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.postForm).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.postForm).mock.calls[1][2]).toEqual(vi.mocked(api.postForm).mock.calls[0][2]);
  expect(api.put).toHaveBeenCalledOnce();
  const savedBody = JSON.stringify(vi.mocked(api.put).mock.calls[0][1]);
  expect(savedBody).toContain(fileId);
  expect(savedBody).toContain("inlineImage");
  expect(savedBody).not.toContain("blob:");
});
