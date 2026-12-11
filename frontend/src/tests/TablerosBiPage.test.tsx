import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import examples from "../../../docs/tableros-bi/contract-examples.json";
// ESPEC §1: export default de la página.
import TablerosBiPage from "../pages/tablerosBi/TablerosBiPage";
import App from "../App";

/*
  QA · Tableros BI (asistente). ESPEC §11, CA-01, 02, 05, 20–26 y 28 (lado frontend).
  El API se simula a nivel de `fetch` con las rutas reales del contrato (/api/<BI_ROUTES>)
  y las respuestas de docs/tableros-bi/contract-examples.json. No se simula api/client.
*/

// ---------------------------------------------------------------- Sesión simulada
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

// ---------------------------------------------------------------- Rutas del contrato (biDashboardContract.ts → BI_ROUTES)
const R = {
  databaseCheck: "/api/implementation/bi-dashboards/database/check",
  users: "/api/implementation/bi-dashboards/users",
  linkCheck: "/api/implementation/bi-dashboards/link/check",
  apply: "/api/implementation/bi-dashboards/apply",
  wizardTypes: "/api/implementation/bi-dashboards/types",
  roles: "/api/roles",
} as const;
const WIZARD_PATH = "/implementacion/tableros-bi";

// ---------------------------------------------------------------- fetch simulado
type Reply = { status?: number; body?: unknown };
type Call = { method: string; path: string; url: string; body: any };
type Handler = (body: any, callNumber: number) => Reply | Promise<Reply>;

let calls: Call[] = [];
let handlers: Record<string, Handler> = {};

function on(method: string, path: string, handler: Handler | Reply) {
  handlers[`${method} ${path}`] = typeof handler === "function" ? handler : () => handler;
}
function callsTo(path: string, method = "POST") {
  return calls.filter((c) => c.path === path && c.method === method);
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(url, "http://localhost").pathname;
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  let body: any;
  if (typeof init.body === "string") {
    try { body = JSON.parse(init.body); } catch { body = init.body; }
  }
  calls.push({ method, path, url, body });
  const n = calls.filter((c) => c.method === method && c.path === path).length;
  const handler = handlers[`${method} ${path}`];
  const reply: Reply = handler ? await handler(body, n) : path === R.roles ? { body: [] } : { status: 404, body: { error: `Sin simular: ${method} ${path}` } };
  return new Response(JSON.stringify(reply.body ?? {}), {
    status: reply.status ?? 200,
    headers: { "Content-Type": "application/json" },
  });
});

// ---------------------------------------------------------------- Datos (ficticios, del contrato)
const DB = examples.applyRequest.database;
const URL_CONTABLE = examples.applyRequest.dashboards[0].url;
const URL_COMERCIAL = examples.applyRequest.dashboards[1].url;

const MSG = {
  listo: "Conexión lista. Todavía no se ha escrito nada en la base.",
  bloqueo: "No se puede continuar con esta base. No se escribió nada.",
  sinTableros: "Esta base todavía no tiene tableros.",
  noDisponible: "— no disponible en esta base",
  caracteres: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.",
  edicion: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
  reemplazo: "La base ya tiene un tablero Comercial: se le cambiará solo el enlace. Los demás tableros no se tocan.",
  repetido: "Ya agregó un tablero Contable. Quítelo de la lista si quiere cambiarlo.",
  agregueUno: "Agregue al menos un tablero para continuar.",
  truncado: "Se muestran los primeros 5.000 usuarios. Use el buscador.",
  notaUsuarios: "Solo usuarios activos y con correo. Si alguien usa un perfil, el permiso se le da al perfil.",
  sinUsuarios: "No marcó usuarios: solo se escriben los enlaces",
  sinPermiso: "No tiene permiso para aplicar tableros BI.",
  exito: "Listo. 2 tablero(s) escritos y 7 permiso(s) nuevos.",
};

// ---------------------------------------------------------------- Ayudas de búsqueda por texto
const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** Elemento más profundo cuyo texto (unido entre hijos) contiene `expected`. */
function contiene(expected: string) {
  return (_: string, el: Element | null) =>
    !!el && norm(el.textContent).includes(expected) && !Array.from(el.children).some((c) => norm(c.textContent).includes(expected));
}
/** Elemento más profundo cuyo texto (unido entre hijos) es exactamente `expected`. */
function exacto(expected: string) {
  return (_: string, el: Element | null) =>
    !!el && norm(el.textContent) === expected && !Array.from(el.children).some((c) => norm(c.textContent) === expected);
}
async function verTexto(expected: string) {
  try {
    await screen.findAllByText(contiene(expected), undefined, { timeout: 5000 });
  } catch {
    throw new Error(`No aparece en pantalla el texto «${expected}».`);
  }
}
function noHayTexto(expected: string) {
  expect(screen.queryAllByText(contiene(expected))).toHaveLength(0);
}
function cuerpo() {
  return norm(document.body.textContent);
}

// ---------------------------------------------------------------- Render
function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[WIZARD_PATH]}>
        <Routes><Route path={WIZARD_PATH} element={<TablerosBiPage />} /></Routes>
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

// ---------------------------------------------------------------- Pasos
function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function llenarConexion() {
  change(/^Servidor y puerto/, DB.server);
  change(/^Base de datos/, DB.databaseName);
  change(/^Usuario SQL/, DB.username);
  change(/^Contraseña/, DB.password);
}
function boton(name: string | RegExp) {
  return screen.getByRole("button", { name });
}
async function probarConexion() {
  llenarConexion();
  fireEvent.click(boton("Probar conexión"));
  await verTexto(MSG.listo);
}
async function conectar() {
  await probarConexion();
  fireEvent.click(boton("Continuar"));
  await verTexto("Agregar o cambiar un tablero");
}
function selectTipo() {
  return screen.getByLabelText(/^Tipo de tablero/) as HTMLSelectElement;
}
function opciones() {
  return within(selectTipo()).getAllByRole("option") as HTMLOptionElement[];
}
/** index 1 = Contable, 2 = Comercial, 3 = Inventario (index 0 = «Seleccione…»). */
function elegirTipo(index: number) {
  fireEvent.change(selectTipo(), { target: { value: opciones()[index].value } });
}
function escribirEnlace(url: string) {
  change(/^Enlace para insertar \(embed\)/, url);
}
function agregar(index: number, url: string) {
  elegirTipo(index);
  escribirEnlace(url);
  fireEvent.click(boton("Agregar"));
}
async function irAPaso3() {
  await conectar();
  agregar(1, URL_CONTABLE);
  await screen.findByText(exacto("Contable · Nuevo"));
  agregar(2, URL_COMERCIAL);
  await screen.findByText(exacto("Comercial · Reemplaza el enlace actual"));
  fireEvent.click(boton("Continuar"));
  await verTexto("¿Qué usuarios tendrán acceso?");
  await screen.findByRole("row", { name: /Ana María Gómez/ });
}
function fila(nombre: RegExp) {
  return screen.getByRole("row", { name: nombre });
}
function casilla(nombre: RegExp) {
  return within(fila(nombre)).getByRole("checkbox") as HTMLInputElement;
}
async function irAPaso4(marcar: RegExp[] = [/Ana María Gómez/, /Gerencia/]) {
  await irAPaso3();
  marcar.forEach((n) => fireEvent.click(casilla(n)));
  fireEvent.click(boton("Continuar"));
  await verTexto("Revise antes de aplicar");
}
async function confirmarAplicar() {
  fireEvent.click(boton("Aplicar en la base"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Sí, escribir en la base" }));
}

// ---------------------------------------------------------------- Ciclo
beforeEach(() => {
  calls = [];
  handlers = {};
  session.roles = ["super_admin"];
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
  sessionStorage.clear();
  on("POST", R.databaseCheck, { body: examples.databaseCheckOk });
  on("POST", R.users, { body: examples.users });
  on("POST", R.linkCheck, { body: examples.linkCheckValid });
  on("POST", R.apply, { body: examples.applyOk });
  on("GET", R.wizardTypes, { body: { types: examples.databaseCheckOk.types.map((t) => ({ ...t, available: true })) } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ================================================================= CA-01 / CA-02 permisos
describe("Tableros BI · permisos (CA-01, CA-02)", () => {
  it("CA-01 sin implementation.bi_dashboards.view la ruta muestra No autorizado y no llama al API del asistente", async () => {
    session.roles = ["qa_sin_bi"];
    on("GET", R.roles, { body: [role("qa_sin_bi", ["implementation.checklists.view"])] });
    renderApp(WIZARD_PATH);
    expect(await screen.findByRole("heading", { name: "No autorizado" }, { timeout: 10000 })).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes("/bi-dashboards"))).toBe(false);
  });

  it("CA-01 con implementation.bi_dashboards.view la ruta /implementacion/tableros-bi abre el asistente", async () => {
    session.roles = ["qa_bi_view"];
    on("GET", R.roles, { body: [role("qa_bi_view", ["implementation.bi_dashboards.view"])] });
    renderApp(WIZARD_PATH);
    expect((await screen.findAllByRole("heading", { name: "Tableros BI" }, { timeout: 10000 })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "No autorizado" })).toBeNull();
    expect(screen.getByLabelText(/^Servidor y puerto/)).toBeInTheDocument();
  });

  it("CA-02 sin implementation.bi_dashboards.apply «Aplicar en la base» está deshabilitado con el texto de §11", async () => {
    session.roles = ["qa_bi_view"];
    on("GET", R.roles, { body: [role("qa_bi_view", ["implementation.bi_dashboards.view"])] });
    renderApp(WIZARD_PATH);
    await screen.findByLabelText(/^Servidor y puerto/, undefined, { timeout: 10000 });
    await irAPaso4();
    expect(boton("Aplicar en la base")).toBeDisabled();
    await verTexto(MSG.sinPermiso);
    fireEvent.click(boton("Aplicar en la base"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(callsTo(R.apply)).toHaveLength(0);
  });

  it("CA-02 con permiso apply (super_admin) el botón está habilitado y no aparece el aviso", async () => {
    renderPage();
    await irAPaso4();
    expect(boton("Aplicar en la base")).toBeEnabled();
    noHayTexto(MSG.sinPermiso);
  });
});

// ================================================================= CA-20 paso 1
describe("Tableros BI · paso 1 Conexión (CA-20, CA-28)", () => {
  it("muestra título, pasos y los campos de conexión; la contraseña es de tipo password", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Tableros BI" })).toBeInTheDocument();
    for (const paso of ["Conexión", "Tableros", "Usuarios", "Confirmar"]) {
      expect(screen.getAllByText(exacto(paso)).length).toBeGreaterThan(0);
    }
    expect(screen.getByLabelText(/^Servidor y puerto/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Base de datos/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Usuario SQL/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Contraseña/)).toHaveAttribute("type", "password");
  });

  it("CA-20 no avanza sin probar la conexión: no hay «Continuar» y no se llama a database/check", () => {
    renderPage();
    expect(screen.queryByRole("button", { name: "Continuar" })).toBeNull();
    llenarConexion();
    expect(screen.queryByRole("button", { name: "Continuar" })).toBeNull();
    expect(callsTo(R.databaseCheck)).toHaveLength(0);
  });

  it("CA-28 «Probar conexión» envía {database} del contrato y muestra cada chequeo devuelto", async () => {
    renderPage();
    await probarConexion();
    expect(callsTo(R.databaseCheck)).toHaveLength(1);
    expect(callsTo(R.databaseCheck)[0].body).toStrictEqual({ database: DB });
    for (const check of examples.databaseCheckOk.checks) await verTexto(check.message);
    expect(boton("Continuar")).toBeEnabled();
    expect(callsTo(R.apply)).toHaveLength(0);
  });

  it("CA-20 si blocking: aviso de bloqueo, mensajes de error y sin «Continuar»", async () => {
    on("POST", R.databaseCheck, { body: examples.databaseCheckBlocking });
    renderPage();
    llenarConexion();
    fireEvent.click(boton("Probar conexión"));
    await verTexto(MSG.bloqueo);
    for (const check of examples.databaseCheckBlocking.checks) await verTexto(check.message);
    noHayTexto(MSG.listo);
    expect(screen.queryByRole("button", { name: "Continuar" })).toBeNull();
  });

  it("CA-20 cambiar cualquier campo después de probar invalida la prueba (oculta «Continuar»)", async () => {
    renderPage();
    for (const [label, value] of [
      [/^Servidor y puerto/, "otro.ejemplo.com,1433"],
      [/^Base de datos/, "OTRA-DB"],
      [/^Usuario SQL/, "otro"],
      [/^Contraseña/, "otra-clave"],
    ] as const) {
      await probarConexion();
      expect(boton("Continuar")).toBeInTheDocument();
      change(label, value);
      await waitFor(() => expect(screen.queryByRole("button", { name: "Continuar" })).toBeNull());
    }
  });

  it("franja de pasos 2–4: servidor, «Base: DEMO-DB» y «Cambiar conexión» vuelve al paso 1 sin borrar campos", async () => {
    renderPage();
    await conectar();
    await verTexto(`Base: ${examples.databaseCheckOk.databaseName}`);
    await verTexto(DB.server);
    fireEvent.click(boton("Cambiar conexión"));
    expect(await screen.findByRole("button", { name: "Probar conexión" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Servidor y puerto/)).toHaveValue(DB.server);
    expect(screen.getByLabelText(/^Base de datos/)).toHaveValue(DB.databaseName);
    expect(screen.getByLabelText(/^Usuario SQL/)).toHaveValue(DB.username);
    expect(screen.getByLabelText(/^Contraseña/)).toHaveValue(DB.password);
  });
});

// ================================================================= CA-05 / CA-21 paso 2
describe("Tableros BI · paso 2 Tableros (CA-05, CA-21)", () => {
  it("lista los tableros que ya tiene la base", async () => {
    renderPage();
    await conectar();
    await verTexto("Tableros que ya tiene esta base");
    await verTexto("Comercial");
    noHayTexto(MSG.sinTableros);
  });

  it("si la base no tiene tableros muestra «Esta base todavía no tiene tableros.»", async () => {
    on("POST", R.databaseCheck, { body: { ...examples.databaseCheckOk, dashboards: [] } });
    renderPage();
    await conectar();
    await verTexto(MSG.sinTableros);
  });

  it("CA-05 select «Tipo de tablero»: vacío con «Seleccione…», tipos en orden y el no disponible deshabilitado", async () => {
    renderPage();
    await conectar();
    expect(selectTipo()).toHaveValue("");
    const ops = opciones();
    const types = examples.databaseCheckOk.types;
    expect(ops).toHaveLength(1 + types.length);
    expect(norm(ops[0].textContent)).toBe("Seleccione…");
    expect(types.some((t) => !t.available)).toBe(true);
    types.forEach((t, i) => {
      const op = ops[i + 1];
      expect(norm(op.textContent)).toContain(t.name);
      expect(op.disabled).toBe(!t.available);
      if (t.available) expect(norm(op.textContent)).not.toContain(MSG.noDisponible);
      else expect(norm(op.textContent)).toContain(MSG.noDisponible);
    });
  });

  it("CA-21 validación local con normalizeDashboardUrl: enlace de edición → mensaje y no se agrega", async () => {
    renderPage();
    await conectar();
    agregar(1, examples.linkCheckBadFormat.normalizedUrl);
    await verTexto(MSG.edicion);
    expect(screen.queryByText(exacto("Contable · Nuevo"))).toBeNull();
    expect(callsTo(R.linkCheck)).toHaveLength(0);
  });

  it("CA-21 «Vista previa» abre iframe «Vista previa del tablero» con el enlace normalizado y «Cerrar vista previa» lo quita", async () => {
    renderPage();
    await conectar();
    const crudo = `  "${URL_CONTABLE.replace("https://", "http://")}"  `;
    escribirEnlace(crudo);
    fireEvent.click(boton("Vista previa"));
    const frame = await screen.findByTitle("Vista previa del tablero");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("src")).toBe(URL_CONTABLE);
    fireEvent.click(boton("Cerrar vista previa"));
    await waitFor(() => expect(screen.queryByTitle("Vista previa del tablero")).toBeNull());
  });

  it("§16.2 enlace con < o \" → «caracteres no permitidos»: no se agrega ni abre la vista previa", async () => {
    renderPage();
    await conectar();
    for (const bad of [`${URL_CONTABLE}&x=<b`, `${URL_CONTABLE}&x="b`]) {
      agregar(1, bad);
      await verTexto(MSG.caracteres);
      expect(screen.queryByText(exacto("Contable · Nuevo"))).toBeNull();
      fireEvent.click(boton("Vista previa"));
      await verTexto(MSG.caracteres);
      expect(screen.queryByTitle("Vista previa del tablero")).toBeNull();
    }
    expect(callsTo(R.linkCheck)).toHaveLength(0);
    expect(callsTo(R.apply)).toHaveLength(0);
  });

  it("CA-21 «Vista previa» con enlace inválido muestra el mensaje y no abre iframe", async () => {
    renderPage();
    await conectar();
    escribirEnlace("https://ejemplo.com/view?r=abc");
    fireEvent.click(boton("Vista previa"));
    await verTexto("No es un enlace de Power BI.");
    expect(screen.queryByTitle("Vista previa del tablero")).toBeNull();
  });

  it("«Verificar enlace» llama link/check con {url} y muestra «Enlace válido: {reportName}»", async () => {
    renderPage();
    await conectar();
    escribirEnlace(URL_CONTABLE);
    fireEvent.click(boton("Verificar enlace"));
    await verTexto(`Enlace válido: ${examples.linkCheckValid.reportName}`);
    expect(callsTo(R.linkCheck)).toHaveLength(1);
    expect(callsTo(R.linkCheck)[0].body).toStrictEqual({ url: URL_CONTABLE });
  });

  it("«Verificar enlace» con enlace que no abre muestra el mensaje del API (solo informativo)", async () => {
    const message = "Este enlace no abre ningún tablero. Revise que esté publicado.";
    on("POST", R.linkCheck, { body: { normalizedUrl: URL_CONTABLE, formatOk: true, message, reachable: false } });
    renderPage();
    await conectar();
    escribirEnlace(URL_CONTABLE);
    fireEvent.click(boton("Verificar enlace"));
    await verTexto(message);
    elegirTipo(1);
    fireEvent.click(boton("Agregar"));
    expect(await screen.findByText(exacto("Contable · Nuevo"))).toBeInTheDocument();
  });

  it("CA-21 agregar: tipo nuevo → «Contable · Nuevo»; tipo ya en la base → aviso y «Comercial · Reemplaza el enlace actual»", async () => {
    renderPage();
    await conectar();
    await verTexto("Por escribir en la base");
    agregar(1, URL_CONTABLE);
    expect(await screen.findByText(exacto("Contable · Nuevo"))).toBeInTheDocument();
    agregar(2, URL_COMERCIAL);
    expect(await screen.findByText(exacto("Comercial · Reemplaza el enlace actual"))).toBeInTheDocument();
    await verTexto(MSG.reemplazo);
  });

  it("CA-21 tipo repetido en la lista → mensaje y no se duplica", async () => {
    renderPage();
    await conectar();
    agregar(1, URL_CONTABLE);
    await screen.findByText(exacto("Contable · Nuevo"));
    agregar(1, URL_COMERCIAL);
    await verTexto(MSG.repetido);
    expect(screen.getAllByText(exacto("Contable · Nuevo"))).toHaveLength(1);
  });

  it("CA-21 «Quitar» saca el tablero de la lista y permite agregarlo de nuevo", async () => {
    renderPage();
    await conectar();
    agregar(1, URL_CONTABLE);
    await screen.findByText(exacto("Contable · Nuevo"));
    fireEvent.click(screen.getByRole("button", { name: /^Quitar/ }));
    await waitFor(() => expect(screen.queryByText(exacto("Contable · Nuevo"))).toBeNull());
    agregar(1, URL_CONTABLE);
    expect(await screen.findByText(exacto("Contable · Nuevo"))).toBeInTheDocument();
  });

  it("CA-21 «Continuar» sin tableros → «Agregue al menos un tablero para continuar.» y no pasa al paso 3", async () => {
    renderPage();
    await conectar();
    fireEvent.click(boton("Continuar"));
    await verTexto(MSG.agregueUno);
    noHayTexto("¿Qué usuarios tendrán acceso?");
    expect(callsTo(R.users)).toHaveLength(0);
  });
});

// ================================================================= CA-22 paso 3
describe("Tableros BI · paso 3 Usuarios (CA-22)", () => {
  it("ignora usuarios de una compañía anterior aunque compartan ID y respondan después", async () => {
    let resolverEmpresaA!: (reply: Reply) => void;
    const empresaA = new Promise<Reply>((resolve) => { resolverEmpresaA = resolve; });
    const original = examples.databaseCheckOk;
    const usuario = examples.users.users[0];
    on("POST", R.databaseCheck, (_body, n) => ({ body: n === 1 ? original : {
      ...original, databaseName: "EMPRESA-B", fingerprint: "d".repeat(64),
    } }));
    on("POST", R.users, (_body, n) => n === 1 ? empresaA : {
      body: { ...examples.users, users: [{ ...usuario, name: "Persona empresa B" }] },
    });
    renderPage();
    await conectar();
    agregar(1, URL_CONTABLE);
    fireEvent.click(boton("Continuar"));
    await verTexto("Cargando usuarios...");
    expect(callsTo(R.users)).toHaveLength(1);

    fireEvent.click(boton("Cambiar conexión"));
    change(/^Base de datos/, "EMPRESA-B");
    fireEvent.click(boton("Probar conexión"));
    await verTexto(MSG.listo);
    fireEvent.click(boton("Continuar"));
    agregar(1, URL_CONTABLE);
    fireEvent.click(boton("Continuar"));
    await screen.findByRole("row", { name: /Persona empresa B/ });
    expect(casilla(/Persona empresa B/)).not.toBeChecked();
    expect(callsTo(R.users)[1].body.database.databaseName).toBe("EMPRESA-B");
    fireEvent.click(casilla(/Persona empresa B/));

    await act(async () => resolverEmpresaA({
      body: { ...examples.users, users: [{ ...usuario, name: "Persona empresa A" }] },
    }));
    expect(screen.queryByRole("row", { name: /Persona empresa A/ })).not.toBeInTheDocument();
    expect(casilla(/Persona empresa B/)).toBeChecked();
    fireEvent.click(boton("Continuar"));
    await verTexto("Revise antes de aplicar");
    await confirmarAplicar();
    await waitFor(() => expect(callsTo(R.apply)).toHaveLength(1));
    expect(callsTo(R.apply)[0].body).toMatchObject({
      database: { databaseName: "EMPRESA-B" }, confirmationToken: "d".repeat(64), userIds: [usuario.id],
    });
  });

  it("carga users con {database}, muestra la tabla, la nota y los tableros agregados", async () => {
    renderPage();
    await irAPaso3();
    expect(callsTo(R.users)).toHaveLength(1);
    expect(callsTo(R.users)[0].body).toStrictEqual({ database: DB });
    await verTexto("Los que marque tendrán acceso a todos los tableros que agregó en el paso anterior:");
    for (const header of ["Nombre completo", "NIT / cédula", "Correo"]) {
      expect(screen.getByRole("columnheader", { name: header })).toBeInTheDocument();
    }
    for (const u of examples.users.users) {
      const row = fila(new RegExp(u.name));
      expect(row).toHaveTextContent(u.nit);
      expect(row).toHaveTextContent(u.email);
    }
    await verTexto(MSG.notaUsuarios);
    expect(screen.getByText(exacto("0 seleccionados"))).toBeInTheDocument();
    noHayTexto(MSG.truncado);
  });

  it("búsqueda sin tildes ni mayúsculas (nombre), sin puntos (NIT) y por correo", async () => {
    renderPage();
    await irAPaso3();
    const buscador = screen.getByPlaceholderText("Buscar por nombre, NIT / cédula o correo");

    fireEvent.change(buscador, { target: { value: "MARIA GOMEZ" } });
    await waitFor(() => expect(screen.queryByRole("row", { name: /Carlos Restrepo/ })).toBeNull());
    expect(fila(/Ana María Gómez/)).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /Gerencia/ })).toBeNull();

    fireEvent.change(buscador, { target: { value: "71345902" } });
    await waitFor(() => expect(screen.queryByRole("row", { name: /Ana María Gómez/ })).toBeNull());
    expect(fila(/Carlos Restrepo/)).toBeInTheDocument();

    fireEvent.change(buscador, { target: { value: "gerencia@ejemplo" } });
    await waitFor(() => expect(screen.queryByRole("row", { name: /Carlos Restrepo/ })).toBeNull());
    expect(fila(/Gerencia/)).toBeInTheDocument();
  });

  it("«Seleccionar todos» marca solo los visibles y el contador lo refleja", async () => {
    renderPage();
    await irAPaso3();
    const buscador = screen.getByPlaceholderText("Buscar por nombre, NIT / cédula o correo");
    fireEvent.change(buscador, { target: { value: "gerencia" } });
    await waitFor(() => expect(screen.queryByRole("row", { name: /Ana María Gómez/ })).toBeNull());
    fireEvent.click(screen.getByRole("checkbox", { name: "Seleccionar todos" }));
    expect(await screen.findByText(exacto("1 seleccionados"))).toBeInTheDocument();
    fireEvent.change(buscador, { target: { value: "" } });
    await screen.findByRole("row", { name: /Ana María Gómez/ });
    expect(casilla(/Gerencia/)).toBeChecked();
    expect(casilla(/Ana María Gómez/)).not.toBeChecked();
    expect(casilla(/Carlos Restrepo/)).not.toBeChecked();
    fireEvent.click(casilla(/Carlos Restrepo/));
    expect(await screen.findByText(exacto("2 seleccionados"))).toBeInTheDocument();
  });

  it("si truncated muestra «Se muestran los primeros 5.000 usuarios. Use el buscador.»", async () => {
    on("POST", R.users, { body: { ...examples.users, truncated: true } });
    renderPage();
    await irAPaso3();
    await verTexto(MSG.truncado);
  });
});

// ================================================================= CA-23 paso 4
describe("Tableros BI · paso 4 Confirmar (CA-23)", () => {
  it("resumen: base, tableros Nuevo/Reemplaza, usuarios → INF › INF2 › códigos", async () => {
    renderPage();
    await irAPaso4();
    const texto = cuerpo();
    expect(texto).toContain(examples.databaseCheckOk.databaseName);
    expect(texto).toContain("2 usuarios → INF › INF2 › ");
    expect(texto).toContain("INF21");
    expect(texto).toContain("INF25");
    expect(texto).toContain("Nuevo");
    expect(texto).toContain("Reemplaza el enlace actual");
    expect(texto).not.toContain(MSG.sinUsuarios);
  });

  it("sin usuarios marcados: «No marcó usuarios: solo se escriben los enlaces»", async () => {
    renderPage();
    await irAPaso4([]);
    await verTexto(MSG.sinUsuarios);
  });

  it("«Aplicar en la base» abre el diálogo; «Cancelar» lo cierra y no llama a apply", async () => {
    renderPage();
    await irAPaso4();
    fireEvent.click(boton("Aplicar en la base"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(contiene("¿Escribir en la base de datos?")).length).toBeGreaterThan(0);
    expect(norm(dialog.textContent)).toContain("Contable");
    expect(norm(dialog.textContent)).toContain("Comercial");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsTo(R.apply)).toHaveLength(0);
  });

  it("«Sí, escribir en la base» envía a apply el cuerpo exacto del contrato con confirmationToken = fingerprint", async () => {
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await waitFor(() => expect(callsTo(R.apply)).toHaveLength(1));
    const body = callsTo(R.apply)[0].body;
    expect(Object.keys(body).sort()).toEqual(["confirmationToken", "dashboards", "database", "userIds"]);
    expect({ ...body, userIds: [...body.userIds].sort((a: number, b: number) => a - b) }).toStrictEqual(examples.applyRequest);
    expect(body.confirmationToken).toBe(examples.databaseCheckOk.fingerprint);
    await verTexto(MSG.exito);
  });
});

// ================================================================= CA-24 después de aplicar
describe("Tableros BI · después de aplicar (CA-24)", () => {
  it("«Terminar» vuelve al paso 1 con los campos de conexión llenos", async () => {
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await verTexto(MSG.exito);
    fireEvent.click(boton("Terminar"));
    expect(await screen.findByRole("button", { name: "Probar conexión" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Servidor y puerto/)).toHaveValue(DB.server);
    expect(screen.getByLabelText(/^Base de datos/)).toHaveValue(DB.databaseName);
    expect(screen.getByLabelText(/^Usuario SQL/)).toHaveValue(DB.username);
    expect(screen.getByLabelText(/^Contraseña/)).toHaveValue(DB.password);
  });

  it("«Configurar otro tablero» bloquea la revisión anterior hasta recibir el catálogo vigente", async () => {
    let completarRevision!: (reply: Reply) => void;
    const revision = new Promise<Reply>((resolve) => { completarRevision = resolve; });
    const original = examples.databaseCheckOk;
    on("POST", R.databaseCheck, (_body, n) => n === 1 ? { body: original } : revision);
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await verTexto(MSG.exito);
    expect(callsTo(R.databaseCheck)).toHaveLength(1);
    fireEvent.click(boton("Configurar otro tablero con la misma conexión"));
    await waitFor(() => expect(callsTo(R.databaseCheck)).toHaveLength(2));
    expect(callsTo(R.databaseCheck)[1].body).toStrictEqual({ database: DB });
    expect(await screen.findByRole("button", { name: "Probando..." })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Continuar|Atrás|Aplicar en la base/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Tipo de tablero/)).not.toBeInTheDocument();
    expect(callsTo(R.apply)).toHaveLength(1);
    completarRevision({ body: {
      ...original,
      fingerprint: "c".repeat(64),
      types: original.types.map((tipo) => tipo.id === 1 ? { ...tipo, name: "BI Contable vigente" } : tipo),
    } });
    await verTexto("Agregar o cambiar un tablero");
    expect(within(selectTipo()).getByRole("option", { name: /BI Contable vigente/ })).toBeInTheDocument();
    expect(screen.queryByText(contiene("· Nuevo"))).toBeNull();
    expect(screen.queryByText(contiene("· Reemplaza el enlace actual"))).toBeNull();
    agregar(1, URL_CONTABLE);
    await screen.findByText(exacto("Contable · Nuevo"));
    fireEvent.click(boton("Continuar"));
    await screen.findByRole("row", { name: /Ana María Gómez/ });
    expect(screen.getByText(exacto("0 seleccionados"))).toBeInTheDocument();
    for (const u of examples.users.users) expect(casilla(new RegExp(u.name))).not.toBeChecked();
  });
});

// ================================================================= CA-25 errores de apply
describe("Tableros BI · errores al aplicar (CA-25)", () => {
  it("409 stale: descarta la selección y exige revisar el código de menú vigente antes de volver a aplicar", async () => {
    const original = examples.databaseCheckOk;
    const refreshed = {
      ...original,
      fingerprint: "b".repeat(64),
      types: original.types.map((tipo) => tipo.id === 1 ? { ...tipo, menuCode: "INF30" } : tipo),
    };
    on("POST", R.databaseCheck, (_body, n) => ({ body: n === 1 ? original : refreshed }));
    on("POST", R.apply, (_body, n) => n === 1
      ? { status: 409, body: examples.applyStale }
      : { body: examples.applyOk });
    renderPage();
    await irAPaso4();
    await verTexto("INF21, INF25");
    await confirmarAplicar();
    await verTexto(examples.applyStale.error);
    await verTexto("Seleccione de nuevo los tableros y los usuarios");
    await verTexto("Todavía no ha agregado tableros.");
    expect(callsTo(R.databaseCheck)).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Aplicar en la base" })).not.toBeInTheDocument();
    fireEvent.click(boton("Continuar"));
    await verTexto(MSG.agregueUno);
    expect(callsTo(R.apply)).toHaveLength(1);

    agregar(1, URL_CONTABLE);
    fireEvent.click(boton("Continuar"));
    await screen.findByRole("row", { name: /Ana María Gómez/ });
    expect(casilla(/Ana María Gómez/)).not.toBeChecked();
    expect(casilla(/Gerencia/)).not.toBeChecked();
    fireEvent.click(casilla(/Ana María Gómez/));
    fireEvent.click(boton("Continuar"));
    await verTexto("Revise antes de aplicar");
    await verTexto("INF30");
    noHayTexto("INF21");
    expect(callsTo(R.apply)).toHaveLength(1);
    await confirmarAplicar();
    await waitFor(() => expect(callsTo(R.apply)).toHaveLength(2));
    expect(callsTo(R.apply)[1].body).toMatchObject({
      confirmationToken: refreshed.fingerprint,
      dashboards: [{ typeId: 1, url: URL_CONTABLE }],
      userIds: [101],
    });
  });

  it("409 invalidUserIds: desmarca esos usuarios, recarga la lista y muestra el mensaje", async () => {
    on("POST", R.apply, (_body, n) => (n === 1 ? { status: 409, body: examples.applyInvalidUsers } : { body: examples.applyOk }));
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await verTexto(examples.applyInvalidUsers.error);
    await waitFor(() => expect(callsTo(R.users)).toHaveLength(2));
    if (!screen.queryByRole("button", { name: "Aplicar en la base" })) {
      // La página volvió al paso 3: la persona ve la lista recargada.
      await screen.findByRole("row", { name: /Gerencia/ });
      expect(casilla(/Gerencia/)).not.toBeChecked();
      expect(casilla(/Ana María Gómez/)).toBeChecked();
      fireEvent.click(boton("Continuar"));
      await verTexto("Revise antes de aplicar");
    }
    await confirmarAplicar();
    await waitFor(() => expect(callsTo(R.apply)).toHaveLength(2));
    expect(callsTo(R.apply)[1].body.userIds).toEqual([101]);
  });

  it("502 databaseChanged unknown: muestra el mensaje fijo y no reintenta", async () => {
    on("POST", R.apply, { status: 502, body: examples.applyCommitUnknown });
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await verTexto(examples.applyCommitUnknown.error);
    await new Promise((r) => setTimeout(r, 300));
    expect(callsTo(R.apply)).toHaveLength(1);
    noHayTexto(MSG.exito);
  });
});

// ================================================================= CA-26 contraseña
describe("Tableros BI · contraseña (CA-26, RN-01)", () => {
  it("la contraseña viaja en cada solicitud pero nunca se guarda en localStorage/sessionStorage ni va en la URL", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const localSet = vi.spyOn(window.localStorage, "setItem");
    const sessionSet = vi.spyOn(window.sessionStorage, "setItem");
    renderPage();
    await irAPaso4();
    await confirmarAplicar();
    await verTexto(MSG.exito);

    for (const spy of [setItem, localSet, sessionSet]) {
      for (const args of spy.mock.calls) expect(args.join(" ")).not.toContain(DB.password);
    }
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i)!;
        expect(`${k} ${storage.getItem(k)}`).not.toContain(DB.password);
      }
    }
    for (const c of calls) expect(c.url).not.toContain(DB.password);
    for (const path of [R.databaseCheck, R.users, R.apply]) {
      expect(callsTo(path)[0].body.database.password).toBe(DB.password);
    }
  });
});
