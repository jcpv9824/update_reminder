import { describe, expect, it } from "vitest";
import { ChartColumn, SlidersHorizontal } from "lucide-react";
import { MODULOS, opcionesPermitidas, rutaInicial } from "../menu";
import type { RoleDefinition } from "../permissionModel";

/* QA · Menú de Tableros BI (ESPEC §9 corregido por §16.6, CA-01). Checklists sigue última (CA-38). */

const role = (permissions: string[]): RoleDefinition => ({
  id: "qa_rol", name: "QA", permissions, active: true, system: false, taskVisibility: { domain: "none", database: "none" },
});
const rutas = (permissions: string[]) => opcionesPermitidas(["qa_rol"], [role(permissions)]).map((o) => o.ruta);

describe("Menú · Tableros BI", () => {
  it("Implementación › «Tableros BI» justo antes de «Checklists», con su ruta, permiso e ícono", () => {
    const elementos = MODULOS.find((m) => m.etiqueta === "Implementación")!.elementos;
    const checklists = elementos.findIndex((e) => e.etiqueta === "Checklists");
    const bi = elementos.findIndex((e) => e.etiqueta === "Tableros BI");
    expect(checklists).toBeGreaterThanOrEqual(0);
    expect(bi).toBeGreaterThanOrEqual(0);
    expect(bi).toBe(checklists - 1);
    expect(elementos[bi]).toMatchObject({ ruta: "/implementacion/tableros-bi", permiso: "implementation.bi_dashboards.view" });
    expect(elementos[bi].permisos).toBeUndefined();
    expect(elementos[bi].Icono).toBe(ChartColumn);
  });

  it("Configuración › «Tipos de tablero BI» justo antes de «Checklists», con su ruta, permiso e ícono", () => {
    const elementos = MODULOS.find((m) => m.etiqueta === "Configuración")!.elementos;
    const checklists = elementos.findIndex((e) => e.etiqueta === "Checklists");
    const indice = elementos.findIndex((e) => e.etiqueta === "Tipos de tablero BI");
    expect(indice).toBeGreaterThanOrEqual(0);
    expect(indice).toBe(checklists - 1);
    const tipos = elementos[indice];
    expect(tipos).toMatchObject({ ruta: "/configuracion/tipos-tablero-bi", permiso: "configuration.bi_dashboard_types.view" });
    expect(tipos!.permisos).toBeUndefined();
    expect(tipos!.Icono).toBe(SlidersHorizontal);
  });

  it("cada opción aparece una sola vez en todo el menú", () => {
    const todas = MODULOS.flatMap((m) => m.elementos);
    expect(todas.filter((e) => e.ruta === "/implementacion/tableros-bi")).toHaveLength(1);
    expect(todas.filter((e) => e.ruta === "/configuracion/tipos-tablero-bi")).toHaveLength(1);
  });

  it("CA-01 sin implementation.bi_dashboards.view no aparece «Tableros BI»; con él sí", () => {
    expect(rutas(["implementation.checklists.view"])).not.toContain("/implementacion/tableros-bi");
    expect(rutas(["configuration.bi_dashboard_types.view"])).not.toContain("/implementacion/tableros-bi");
    expect(rutas(["implementation.bi_dashboards.apply"])).not.toContain("/implementacion/tableros-bi");
    expect(rutas(["implementation.bi_dashboards.view"])).toContain("/implementacion/tableros-bi");
  });

  it("«Tipos de tablero BI» solo con configuration.bi_dashboard_types.view", () => {
    expect(rutas(["implementation.bi_dashboards.view", "implementation.bi_dashboards.apply"])).not.toContain("/configuracion/tipos-tablero-bi");
    expect(rutas(["configuration.bi_dashboard_types.view"])).toContain("/configuracion/tipos-tablero-bi");
  });

  it("si es la única opción, la persona entra directo a ella", () => {
    expect(rutaInicial(opcionesPermitidas(["qa_rol"], [role(["implementation.bi_dashboards.view"])]))).toBe("/implementacion/tableros-bi");
    expect(rutaInicial(opcionesPermitidas(["qa_rol"], [role(["configuration.bi_dashboard_types.view"])]))).toBe("/configuracion/tipos-tablero-bi");
  });
});
