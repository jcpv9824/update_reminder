import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const apiMock = vi.hoisted(() => ({
  get: vi.fn<(path?: string) => Promise<any>>(async () => ({ items: [], page: 1, pageSize: 10, total: 0 })),
  post: vi.fn<(path: string, body?: any) => Promise<any>>(async () => ({})),
  put: vi.fn<(path: string, body?: any) => Promise<any>>(async () => ({})),
  del: vi.fn<(path: string) => Promise<any>>(async () => ({})),
}));
const authState = vi.hoisted(() => ({
  id: "admin",
  roles: ["super_admin"] as string[],
}));
const moduleState = vi.hoisted(() => ({ enabled: false }));

vi.mock("../api/client", () => ({ api: apiMock }));
vi.mock("../featureFlags", () => ({ get WHATS_NEW_ENABLED() { return moduleState.enabled; } }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    cargando: false,
    usuario: { id: authState.id, email: "admin@empresa.com", displayName: "Admin", roles: authState.roles },
  }),
}));

import UsuariosPage from "../pages/UsuariosPage";

function renderPagina() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const contenido = () => (
    <QueryClientProvider client={qc}>
      <UsuariosPage />
    </QueryClientProvider>
  );
  const vista = render(contenido());
  return { ...vista, recargar: () => vista.rerender(contenido()) };
}

beforeEach(() => {
  authState.id = "admin";
  authState.roles = ["super_admin"];
  moduleState.enabled = false;
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.del.mockReset();
  apiMock.get.mockImplementation(async (path = "") => {
    if (path.endsWith("/business-areas")) return { areas: [], etag: '"version-1"' };
    if (path.startsWith("/roles")) {
      return [
        {
          id: "super_admin",
          name: "Super Administrador",
          permissions: ["updates.tasks.view", "configuration.roles.manage_permissions"],
          taskVisibility: { domain: "all", database: "all" },
          system: true,
          protected: true,
          active: true,
        },
        {
          id: "domain_updater",
          name: "Actualizador de Dominios",
          permissions: ["updates.tasks.view"],
          taskVisibility: { domain: "assigned", database: "none" },
          system: true,
          active: true,
        },
        {
          id: "roles_admin",
          name: "Administrador de Roles",
          permissions: [
            "configuration.roles.view",
            "configuration.roles.create",
            "configuration.roles.edit",
            "configuration.roles.manage_permissions",
            "configuration.roles.manage_task_visibility",
          ],
          taskVisibility: { domain: "none", database: "none" },
          system: false,
          active: true,
        },
      ];
    }
    return {
      items: [{
        id: "user_1",
        displayName: "Laura Pérez",
        email: "laura@empresa.com",
        roles: ["database_updater"],
        area: "support",
        active: true,
        mfaEnabled: true,
        createdAt: "2026-06-01T10:00:00.000Z",
        updatedAt: "2026-06-01T10:00:00.000Z",
      }],
      page: 1,
      pageSize: 10,
      total: 1,
    };
  });
  apiMock.post.mockResolvedValue({});
});

describe("UsuariosPage", () => {
  it("muestra y borra el área del perfil sin volver a enviar sus roles", async () => {
    renderPagina();
    expect(await screen.findByText("Soporte")).toBeInTheDocument();
    expect(screen.getByText("Actualizador de Bases de Datos")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const area = await screen.findByRole("combobox", { name: "Área del usuario" });
    expect(area).toHaveValue("support");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Sin asignar", "Soporte", "Desarrollo", "Administrativo", "Ventas",
    ]);
    fireEvent.change(area, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledWith("/users/user_1", {
      displayName: "Laura Pérez", active: true, area: null,
    }));
  });

  it("omite el área en una edición que no cambió ese dato", async () => {
    renderPagina();
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledWith("/users/user_1", {
      displayName: "Laura Pérez", active: true,
    }));
  });

  it("no arrastra un diálogo de áreas abierto a otro actor", async () => {
    moduleState.enabled = true;
    const { recargar } = renderPagina();
    fireEvent.click(await screen.findByRole("button", { name: "Áreas de Laura Pérez" }));
    expect(screen.getByRole("heading", { name: "Áreas de Laura Pérez" })).toBeInTheDocument();

    authState.id = "otro-admin";
    recargar();
    expect(screen.queryByRole("heading", { name: "Áreas de Laura Pérez" })).toBeNull();

    authState.id = "admin";
    recargar();
    expect(screen.queryByRole("heading", { name: "Áreas de Laura Pérez" })).toBeNull();
  });

  it("muestra todas las áreas en la grilla y refleja las áreas guardadas por el modal", async () => {
    moduleState.enabled = true;
    const previous = apiMock.get.getMockImplementation()!;
    apiMock.get.mockImplementation(async (path) => {
      if (path?.endsWith("/business-areas")) return { areas: ["desarrollo", "soporte"], etag: '"version-1"' };
      const response = await previous(path);
      if (!path?.startsWith("/users?")) return response;
      return { ...response, items: response.items.map((person: any) => ({ ...person, area: "sales", businessAreas: ["desarrollo", "soporte"] })) };
    });
    apiMock.put.mockResolvedValue({ areas: ["desarrollo", "soporte", "ventas"], etag: '"version-2"' });
    renderPagina();
    const row = await screen.findByRole("row", { name: /Laura Pérez/ });
    expect(within(row).getByText("Soporte, Desarrollo")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Áreas de Laura Pérez" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Ventas" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar áreas" }));
    expect(await within(row).findByText("Soporte, Desarrollo, Ventas")).toBeInTheDocument();
  });

  it("muestra los nombres de roles del catálogo y las etiquetas de roles incorporados", async () => {
    const previous = apiMock.get.getMockImplementation()!;
    apiMock.get.mockImplementation(async (path) => {
      const response = await previous(path);
      if (!path?.startsWith("/users?")) return response;
      return { ...response, items: response.items.map((person: any) => ({ ...person, roles: ["roles_admin", "whats_new_support", "client_operations_manager", "audit_viewer"] })) };
    });
    renderPagina();
    const row = await screen.findByRole("row", { name: /Laura Pérez/ });
    expect(await within(row).findByText("Administrador de Roles, Asesor de Soporte · Qué hay de nuevo, Gestor Operativo de Clientes, Consulta de Auditoría")).toBeInTheDocument();
    expect(row.textContent).not.toMatch(/roles_admin|whats_new_support|client_operations_manager|audit_viewer/);
  });

  it("no muestra estado ni controles de segundo factor", async () => {
    renderPagina();
    expect(await screen.findByText("Laura Pérez")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "MFA" })).toBeNull();
    expect(screen.queryByText("Activa", { selector: "td" })).toBeNull();
  });

  it("permite reenviar credenciales generando una nueva contraseña temporal", async () => {
    renderPagina();
    expect(await screen.findByText("Laura Pérez")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Reenviar contraseña/i }));
    expect(await screen.findByRole("heading", { name: /Reenviar contraseña a Laura Pérez/i })).toBeInTheDocument();
    expect(screen.getByText(/nueva contraseña temporal/i)).toBeInTheDocument();
    expect(screen.getByText(/no se pueden recuperar/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Generar y enviar/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/users/user_1/resend-credentials"));
    expect(await screen.findByText(/Se generó una nueva contraseña temporal/i)).toBeInTheDocument();
  });

  it("muestra roles con visibilidad de tareas separada de los permisos", async () => {
    renderPagina();
    fireEvent.click(screen.getByRole("tab", { name: "Roles" }));

    expect(await screen.findByText("Super Administrador")).toBeInTheDocument();
    expect(screen.getByText("Actualizador de Dominios")).toBeInTheDocument();
    expect(screen.getByText("Dominios: Solo asignadas · Bases de Datos: Sin acceso")).toBeInTheDocument();
  });

  it("permite crear un rol seleccionando permisos por módulo", async () => {
    renderPagina();
    fireEvent.click(screen.getByRole("tab", { name: "Roles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Nuevo rol" }));

    fireEvent.change(screen.getByLabelText("Nombre *"), { target: { value: "Supervisor de Actualizaciones" } });
    fireEvent.click(screen.getByLabelText("Actualizaciones"));
    fireEvent.click(screen.getByRole("button", { name: "Guardar rol" }));

    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/roles", expect.objectContaining({
      name: "Supervisor de Actualizaciones",
      taskVisibility: { domain: "none", database: "none" },
    })));
    const body = apiMock.post.mock.calls.find(([path]) => path === "/roles")?.[1];
    expect(body.permissions).toContain("updates.tasks.view");
    expect(body.permissions).toContain("updates.schedules.generate_tasks");
  });

  it("permite quitar una acción individual después de seleccionar un módulo", async () => {
    renderPagina();
    fireEvent.click(screen.getByRole("tab", { name: "Roles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Nuevo rol" }));
    fireEvent.change(screen.getByLabelText("Nombre *"), { target: { value: "Operador limitado" } });
    fireEvent.click(screen.getByLabelText("Actualizaciones"));
    fireEvent.click(screen.getByLabelText("Completar"));
    fireEvent.click(screen.getByRole("button", { name: "Guardar rol" }));

    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/roles", expect.objectContaining({ name: "Operador limitado" })));
    const body = apiMock.post.mock.calls.find(([path]) => path === "/roles")?.[1];
    expect(body.permissions).toContain("updates.tasks.view");
    expect(body.permissions).not.toContain("updates.tasks.complete");
  });

  it("permite eliminar un rol personalizado después de confirmarlo", async () => {
    renderPagina();
    fireEvent.click(screen.getByRole("tab", { name: "Roles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar rol Administrador de Roles" }));
    expect(screen.getByText(/solo se puede eliminar cuando no está asignado/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar rol" }));

    await waitFor(() => expect(apiMock.del).toHaveBeenCalledWith("/roles/roles_admin"));
  });

  it("abre solo la pestaña de roles cuando el usuario no puede ver usuarios", async () => {
    authState.roles = ["roles_admin"];
    renderPagina();

    expect(await screen.findByRole("tab", { name: "Roles" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Usuarios" })).toBeNull();
    expect(screen.queryByText("Laura Pérez")).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalledWith(expect.stringMatching(/^\/users/));
  });
});
