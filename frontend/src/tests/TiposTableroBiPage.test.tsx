import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import examples from "../../../docs/tableros-bi/contract-examples.json";
// ESPEC §1: export default de la página.
import TiposTableroBiPage from "../pages/tablerosBi/TiposTableroBiPage";
import App from "../App";

/*
  QA · Tipos de tablero BI (Configuración). ESPEC §12, CA-27 y protección por
  configuration.bi_dashboard_types.view. API simulado a nivel de `fetch` con las rutas del contrato.
*/

// Los recorridos completos del asistente (y App con rutas) superan los 5 s por defecto en CI.
vi.setConfig({ testTimeout: 20_000 });

const session = vi.hoisted(() => ({ roles: ["super_admin"] as string[] }));
vi.mock("../auth/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({
    cargando: false,
    usuario: { id: "qa-user", email: "qa@ejemplo.com", displayName: "QA", roles: session.roles },
    entrar: vi.fn(),
    cerrarSesion: vi.fn(),
    recargar: vi.fn(),
  }),
}));

// Rutas del contrato (BI_ROUTES.types / typeById / typesOrder)
const TYPES = "/api/configuration/bi-dashboard-types";
const ORDER = "/api/configuration/bi-dashboard-types/order";
const byId = (id: number) => `/api/configuration/bi-dashboard-types/${id}`;
const ROLES = "/api/roles";
const TYPES_PATH = "/configuracion/tipos-tablero-bi";

type BiDashboardType = (typeof examples.types.types)[number];
type Reply = { status?: number; body?: unknown };
type Call = { method: string; path: string; body: any };
type Handler = (body: any, callNumber: number) => Reply;

let calls: Call[] = [];
let handlers: Record<string, Handler> = {};
let current: BiDashboardType[] = [];

function on(method: string, path: string, handler: Handler | Reply) {
  handlers[`${method} ${path}`] = typeof handler === "function" ? handler : () => handler;
}
function callsTo(method: string, path: string) {
  return calls.filter((c) => c.method === method && c.path === path);
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, "http://localhost").pathname;
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  let body: any;
  if (typeof init.body === "string") {
    try { body = JSON.parse(init.body); } catch { body = init.body; }
  }
  calls.push({ method, path, body });
  const n = calls.filter((c) => c.method === method && c.path === path).length;
  const handler = handlers[`${method} ${path}`];
  const reply: Reply = handler ? handler(body, n) : path === ROLES ? { body: [] } : { status: 404, body: { error: `Sin simular: ${method} ${path}` } };
  return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200, headers: { "Content-Type": "application/json" } });
});

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
function contiene(expected: string) {
  return (_: string, el: Element | null) =>
    !!el && norm(el.textContent).includes(expected) && !Array.from(el.children).some((c) => norm(c.textContent).includes(expected));
}
async function verTexto(expected: string) {
  try {
    await screen.findAllByText(contiene(expected), undefined, { timeout: 5000 });
  } catch {
    throw new Error(`No aparece en pantalla el texto «${expected}».`);
  }
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[TYPES_PATH]}>
        <Routes><Route path={TYPES_PATH} element={<TiposTableroBiPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function renderApp(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></QueryClientProvider>);
}
function role(id: string, permissions: string[]) {
  return { id, name: id, permissions, active: true, system: false, taskVisibility: { domain: "none", database: "none" } };
}
function fila(nombre: RegExp) {
  return screen.getByRole("row", { name: nombre });
}
async function listo() {
  await screen.findByRole("row", { name: /BI Inventarios/ });
}
function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  calls = [];
  handlers = {};
  session.roles = ["super_admin"];
  current = examples.types.types.map((t) => ({ ...t }));
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  on("GET", TYPES, () => ({ body: { types: current } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Tipos de tablero BI · protección (configuration.bi_dashboard_types.view)", () => {
  it("sin el permiso la ruta muestra No autorizado y no consulta los tipos", async () => {
    session.roles = ["qa_solo_bi"];
    on("GET", ROLES, { body: [role("qa_solo_bi", ["implementation.bi_dashboards.view", "implementation.bi_dashboards.apply"])] });
    renderApp(TYPES_PATH);
    expect(await screen.findByRole("heading", { name: "No autorizado" }, { timeout: 10000 })).toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith(TYPES))).toBe(false);
  });

  it("con el permiso la ruta /configuracion/tipos-tablero-bi abre la pantalla y carga GET types", async () => {
    session.roles = ["qa_tipos"];
    on("GET", ROLES, { body: [role("qa_tipos", ["configuration.bi_dashboard_types.view"])] });
    renderApp(TYPES_PATH);
    expect((await screen.findAllByRole("heading", { name: "Tipos de tablero BI" }, { timeout: 10000 })).length).toBeGreaterThan(0);
    await waitFor(() => expect(callsTo("GET", TYPES).length).toBeGreaterThan(0));
  });
});

describe("Tipos de tablero BI · pantalla (CA-27, CA-28)", () => {
  it("lista los tipos en orden con sus columnas, el formulario «Nuevo tipo» y la nota al pie", async () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Tipos de tablero BI" })).toBeInTheDocument();
    await listo();
    for (const header of ["Orden", "Nombre en el portal", "Tipo en la lista", "Código de menú", "Activo"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
    const nombres = screen.getAllByRole("row").map((r) => norm(r.textContent)).filter((t) => t.includes("BI "));
    expect(nombres).toHaveLength(3);
    expect(nombres[0]).toContain("BI Contable");
    expect(nombres[1]).toContain("BI Comercial");
    expect(nombres[2]).toContain("BI Inventarios");
    for (const t of examples.types.types) {
      const row = fila(new RegExp(t.name));
      expect(row).toHaveTextContent(t.jsonType);
      expect(row).toHaveTextContent(t.menuCode);
      expect(within(row).getByRole("checkbox")).toHaveProperty("checked", t.active);
      expect(within(row).getByRole("button", { name: /^Editar/ })).toBeInTheDocument();
      expect(within(row).getByRole("button", { name: /^Subir/ })).toBeInTheDocument();
      expect(within(row).getByRole("button", { name: /^Bajar/ })).toBeInTheDocument();
    }
    await verTexto("Nuevo tipo");
    expect(screen.getByLabelText(/^Nombre en el portal/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Tipo en la lista/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Código de menú/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar tipo" })).toBeInTheDocument();
    await verTexto("Un tipo no se borra: se desactiva.");
  });

  it("crear: «Guardar tipo» hace POST con {name, jsonType, menuCode} exactos", async () => {
    on("POST", TYPES, (body) => {
      const created = { id: 4, ...body, sortOrder: 4, active: true, used: false, rowVersion: "AAAAAAAAB9Q=" };
      current = [...current, created];
      return { status: 201, body: created };
    });
    renderPage();
    await listo();
    change(/^Nombre en el portal/, "BI Cartera");
    change(/^Tipo en la lista/, "Cartera");
    change(/^Código de menú/, "INF30");
    fireEvent.click(screen.getByRole("button", { name: "Guardar tipo" }));
    await waitFor(() => expect(callsTo("POST", TYPES)).toHaveLength(1));
    expect(callsTo("POST", TYPES)[0].body).toStrictEqual({ name: "BI Cartera", jsonType: "Cartera", menuCode: "INF30" });
    expect(await screen.findByRole("row", { name: /BI Cartera/ })).toBeInTheDocument();
  });

  it("muestra el mensaje de error del API al guardar", async () => {
    const error = "Ya existe un tipo con ese texto en la lista o ese código de menú.";
    on("POST", TYPES, { status: 409, body: { error } });
    renderPage();
    await listo();
    change(/^Nombre en el portal/, "BI Otro");
    change(/^Tipo en la lista/, "Contable");
    change(/^Código de menú/, "INF31");
    fireEvent.click(screen.getByRole("button", { name: "Guardar tipo" }));
    await verTexto(error);
  });

  it("editar: «Editar {name}» precarga el formulario y PATCH envía name, jsonType, menuCode, active y rowVersion", async () => {
    on("PATCH", byId(2), (body) => ({ body: { ...current[1], ...body, rowVersion: "AAAAAAAAB+A=" } }));
    renderPage();
    await listo();
    fireEvent.click(within(fila(/BI Comercial/)).getByRole("button", { name: /^Editar/ }));
    await verTexto("Editar BI Comercial");
    expect(screen.getByLabelText(/^Nombre en el portal/)).toHaveValue("BI Comercial");
    expect(screen.getByLabelText(/^Tipo en la lista/)).toHaveValue("Comercial");
    expect(screen.getByLabelText(/^Tipo en la lista/)).toBeEnabled();
    expect(screen.getByLabelText(/^Código de menú/)).toHaveValue("INF25");
    change(/^Nombre en el portal/, "BI Ventas");
    fireEvent.click(screen.getByRole("button", { name: "Guardar tipo" }));
    await waitFor(() => expect(callsTo("PATCH", byId(2))).toHaveLength(1));
    expect(callsTo("PATCH", byId(2))[0].body).toStrictEqual({
      name: "BI Ventas", jsonType: "Comercial", menuCode: "INF25", active: true, rowVersion: "AAAAAAAAB9I=",
    });
  });

  it("tipo usado: «Tipo en la lista» deshabilitado con el texto de §12", async () => {
    renderPage();
    await listo();
    fireEvent.click(within(fila(/BI Contable/)).getByRole("button", { name: /^Editar/ }));
    await verTexto("Editar BI Contable");
    expect(screen.getByLabelText(/^Tipo en la lista/)).toBeDisabled();
    await verTexto("Ya hay tableros escritos con este tipo: este texto no se puede cambiar.");
  });

  it("«Bajar» en el primero hace PUT order con todos los ids en el orden nuevo", async () => {
    on("PUT", ORDER, (body) => {
      current = body.ids.map((id: number, i: number) => ({ ...current.find((t) => t.id === id)!, sortOrder: i + 1 }));
      return { body: { types: current } };
    });
    renderPage();
    await listo();
    fireEvent.click(within(fila(/BI Contable/)).getByRole("button", { name: /^Bajar/ }));
    await waitFor(() => expect(callsTo("PUT", ORDER)).toHaveLength(1));
    expect(callsTo("PUT", ORDER)[0].body).toStrictEqual({ ids: [2, 1, 3] });
  });

  it("«Subir» en el último hace PUT order con todos los ids (incluye inactivos)", async () => {
    on("PUT", ORDER, (body) => ({ body: { types: body.ids.map((id: number) => current.find((t) => t.id === id)) } }));
    renderPage();
    await listo();
    fireEvent.click(within(fila(/BI Inventarios/)).getByRole("button", { name: /^Subir/ }));
    await waitFor(() => expect(callsTo("PUT", ORDER)).toHaveLength(1));
    expect(callsTo("PUT", ORDER)[0].body).toStrictEqual({ ids: [1, 3, 2] });
  });

  it("casilla «Activo» hace PATCH con active cambiado y el resto del tipo igual", async () => {
    on("PATCH", byId(3), (body) => ({ body: { ...current[2], ...body, rowVersion: "AAAAAAAAB+E=" } }));
    on("PATCH", byId(2), (body) => ({ body: { ...current[1], ...body, rowVersion: "AAAAAAAAB+F=" } }));
    renderPage();
    await listo();
    fireEvent.click(within(fila(/BI Inventarios/)).getByRole("checkbox"));
    await waitFor(() => expect(callsTo("PATCH", byId(3))).toHaveLength(1));
    expect(callsTo("PATCH", byId(3))[0].body).toStrictEqual({
      name: "BI Inventarios", jsonType: "Inventario", menuCode: "INF29", active: true, rowVersion: "AAAAAAAAB9M=",
    });
    fireEvent.click(within(fila(/BI Comercial/)).getByRole("checkbox"));
    await waitFor(() => expect(callsTo("PATCH", byId(2))).toHaveLength(1));
    expect(callsTo("PATCH", byId(2))[0].body).toStrictEqual({
      name: "BI Comercial", jsonType: "Comercial", menuCode: "INF25", active: false, rowVersion: "AAAAAAAAB9I=",
    });
  });
});
