import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dashboardsFingerprint, formatNit, mergeDashboards, parseDashboardsJson } from "../lib/biDashboardJson";

/*
  Tableros BI — JSON de PowerBiTableros (ESPEC §4). CA-07, CA-08, huella y CA-16 (formatNit).
  Funciones puras: sin SQL ni red.
*/

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const TYPE_ORDER = ["Contable", "Comercial", "Inventario"];

function parsedItems(raw: string) {
  const result = parseDashboardsJson(raw);
  if (!result.ok) throw new Error(`se esperaba ok: ${result.message}`);
  return result.items;
}

describe("CA-08 parseDashboardsJson", () => {
  it.each([[null], [""], ["   "], ["\n\t "]])("%j → lista vacía", (raw) => {
    expect(parseDashboardsJson(raw)).toEqual({ ok: true, items: [] });
  });

  it("lee el formato de SAG Web y conserva las propiedades adicionales en extra", () => {
    const raw = '[{"id":1,"tipo":"Comercial","url":"https://a"},{"id":"2","tipo":"Contable","url":"https://b","color":"#fff","orden":{"x":1}}]';
    expect(parseDashboardsJson(raw)).toEqual({
      ok: true,
      items: [
        { id: 1, tipo: "Comercial", url: "https://a", extra: {} },
        { id: 2, tipo: "Contable", url: "https://b", extra: { color: "#fff", orden: { x: 1 } } },
      ],
    });
  });

  it("acepta un arreglo vacío", () => {
    expect(parseDashboardsJson("[]")).toEqual({ ok: true, items: [] });
  });

  it.each([
    ["JSON inválido", '[{"id":1,'],
    ["no es arreglo (objeto)", '{"id":1,"tipo":"Contable","url":"https://a"}'],
    ["no es arreglo (texto)", '"https://a"'],
    ["elemento que no es objeto", '[1]'],
    ["elemento null", '[null]'],
    ["elemento sin tipo", '[{"id":1,"tipo":"Contable","url":"https://a"},{"id":2,"url":"https://b"}]'],
    ["tipo vacío", '[{"id":1,"tipo":"","url":"https://a"}]'],
    ["tipo que no es texto", '[{"id":1,"tipo":5,"url":"https://a"}]'],
    ["sin url", '[{"id":1,"tipo":"Contable"}]'],
    ["url que no es texto", '[{"id":1,"tipo":"Contable","url":7}]'],
    ["sin id", '[{"tipo":"Contable","url":"https://a"}]'],
    ["id 0", '[{"id":0,"tipo":"Contable","url":"https://a"}]'],
    ["id negativo", '[{"id":-1,"tipo":"Contable","url":"https://a"}]'],
    ["id decimal", '[{"id":1.5,"tipo":"Contable","url":"https://a"}]'],
    ["id texto no numérico", '[{"id":"uno","tipo":"Contable","url":"https://a"}]'],
    ["id repetido", '[{"id":1,"tipo":"Contable","url":"https://a"},{"id":1,"tipo":"Comercial","url":"https://b"}]'],
    ["id repetido como número y como texto", '[{"id":1,"tipo":"Contable","url":"https://a"},{"id":"1","tipo":"Comercial","url":"https://b"}]'],
    ["tipo repetido", '[{"id":1,"tipo":"Contable","url":"https://a"},{"id":2,"tipo":"Contable","url":"https://b"}]'],
    ["tipo repetido sin distinguir mayúsculas ni espacios", '[{"id":1,"tipo":"Contable","url":"https://a"},{"id":2,"tipo":" CONTABLE ","url":"https://b"}]'],
  ])("%s → ok:false con un motivo", (_name, raw) => {
    const result = parseDashboardsJson(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(typeof result.message).toBe("string");
      expect(result.message.trim().length).toBeGreaterThan(0);
    }
  });

  it("el motivo dice qué elemento no tiene tipo", () => {
    const result = parseDashboardsJson('[{"id":1,"tipo":"Contable","url":"https://a"},{"id":2,"url":"https://b"}]');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/2/);
      expect(result.message.toLowerCase()).toContain("tipo");
    }
  });
});

describe("dashboardsFingerprint", () => {
  it("es SHA-256 hex de \"PowerBiTableros/v1\\n\" + contenido", () => {
    const raw = '[{"id":1,"tipo":"Comercial","url":"https://a"}]';
    expect(dashboardsFingerprint(raw)).toBe(sha(`PowerBiTableros/v1\n${raw}`));
    expect(dashboardsFingerprint(raw)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("NULL y vacío dan la misma huella, distinta de cualquier contenido", () => {
    expect(dashboardsFingerprint(null)).toBe(sha("PowerBiTableros/v1\n"));
    expect(dashboardsFingerprint("")).toBe(dashboardsFingerprint(null));
    expect(dashboardsFingerprint("[]")).not.toBe(dashboardsFingerprint(null));
  });

  it("cualquier cambio de texto cambia la huella (no normaliza)", () => {
    expect(dashboardsFingerprint('[{"id":1}]')).not.toBe(dashboardsFingerprint('[{"id": 1}]'));
  });
});

describe("CA-07 mergeDashboards", () => {
  it("reproduce el ejemplo del contrato: agrega Contable y reemplaza Comercial", () => {
    const items = parsedItems('[{"id":1,"tipo":"Comercial","url":"https://viejo"}]');
    const result = mergeDashboards(items, [
      { jsonType: "Contable", url: "https://nuevo-contable" },
      { jsonType: "Comercial", url: "https://nuevo-comercial" },
    ], TYPE_ORDER);
    expect(result.actions).toEqual([{ tipo: "Contable", action: "added" }, { tipo: "Comercial", action: "replaced" }]);
    expect(result.orderBefore).toEqual(["Comercial"]);
    expect(result.orderAfter).toEqual(["Contable", "Comercial"]);
    expect(result.json).toBe('[{"id":2,"tipo":"Contable","url":"https://nuevo-contable"},{"id":1,"tipo":"Comercial","url":"https://nuevo-comercial"}]');
  });

  it("reemplaza en su lugar: conserva id, tipo original y extra; solo cambia url", () => {
    const items = parsedItems('[{"id":7,"tipo":" comercial ","url":"https://viejo","color":"rojo"},{"id":3,"tipo":"Otro","url":"https://otro"}]');
    const result = mergeDashboards(items, [{ jsonType: "Comercial", url: "https://nuevo" }], TYPE_ORDER);
    const replaced = result.items.find((item: { id: number }) => item.id === 7);
    expect(replaced).toEqual({ id: 7, tipo: " comercial ", url: "https://nuevo", extra: { color: "rojo" } });
    expect(result.actions.map((action: { action: string }) => action.action)).toEqual(["replaced"]);
    expect(result.items).toHaveLength(2);
    expect(result.items.find((item: { id: number }) => item.id === 3)).toEqual({ id: 3, tipo: "Otro", url: "https://otro", extra: {} });
  });

  it("un tipo nuevo recibe id = max(id)+1 aunque los ids tengan huecos", () => {
    const items = parsedItems('[{"id":1,"tipo":"A","url":"https://a"},{"id":5,"tipo":"B","url":"https://b"}]');
    const result = mergeDashboards(items, [{ jsonType: "Contable", url: "https://c" }], TYPE_ORDER);
    expect(result.items.find((item: { tipo: string }) => item.tipo === "Contable")).toMatchObject({ id: 6, url: "https://c" });
    expect(result.actions).toEqual([{ tipo: "Contable", action: "added" }]);
  });

  it("con la lista vacía el primer id es 1 y varias adiciones toman ids consecutivos en el orden recibido", () => {
    const result = mergeDashboards([], [
      { jsonType: "Inventario", url: "https://i" },
      { jsonType: "Contable", url: "https://c" },
    ], TYPE_ORDER);
    expect(result.actions).toEqual([{ tipo: "Inventario", action: "added" }, { tipo: "Contable", action: "added" }]);
    expect(result.orderBefore).toEqual([]);
    expect(result.json).toBe('[{"id":2,"tipo":"Contable","url":"https://c"},{"id":1,"tipo":"Inventario","url":"https://i"}]');
  });

  it("ordena por typeOrder (sin distinguir mayúsculas) y deja los desconocidos al final en su orden original", () => {
    const items = parsedItems([
      '[{"id":1,"tipo":"Zeta","url":"https://z"},',
      '{"id":2,"tipo":"INVENTARIO","url":"https://i"},',
      '{"id":3,"tipo":"Alfa","url":"https://a"},',
      '{"id":4,"tipo":"Contable","url":"https://c"}]',
    ].join(""));
    const result = mergeDashboards(items, [{ jsonType: "Comercial", url: "https://m" }], TYPE_ORDER);
    expect(result.orderBefore).toEqual(["Zeta", "INVENTARIO", "Alfa", "Contable"]);
    expect(result.orderAfter).toEqual(["Contable", "Comercial", "INVENTARIO", "Zeta", "Alfa"]);
    expect(result.items.map((item: { id: number }) => item.id)).toEqual([4, 5, 2, 1, 3]);
  });

  it("json exacto: claves id, tipo, url primero, luego extra, sin espacios", () => {
    const items = parsedItems('[ { "url": "https://viejo", "extra1": true, "tipo": "Comercial", "id": "4", "nota": "x" } ]');
    const result = mergeDashboards(items, [{ jsonType: "Contable", url: "https://c" }], TYPE_ORDER);
    expect(result.json).toBe('[{"id":5,"tipo":"Contable","url":"https://c"},{"id":4,"tipo":"Comercial","url":"https://viejo","extra1":true,"nota":"x"}]');
    expect(JSON.parse(result.json)).toEqual(result.items.map((item: { id: number; tipo: string; url: string; extra: Record<string, unknown> }) => ({ id: item.id, tipo: item.tipo, url: item.url, ...item.extra })));
  });

  it("los items que no se tocan conservan id, tipo, url y extra", () => {
    const raw = '[{"id":10,"tipo":"Gerencia","url":"https://g","x":[1,2]},{"id":11,"tipo":"Contable","url":"https://c"}]';
    const result = mergeDashboards(parsedItems(raw), [{ jsonType: "Contable", url: "https://c2" }], TYPE_ORDER);
    expect(result.items).toEqual([
      { id: 11, tipo: "Contable", url: "https://c2", extra: {} },
      { id: 10, tipo: "Gerencia", url: "https://g", extra: { x: [1, 2] } },
    ]);
  });

  it("el resultado se puede volver a leer con parseDashboardsJson", () => {
    const result = mergeDashboards(parsedItems('[{"id":1,"tipo":"Otro","url":"https://o","k":1}]'), [{ jsonType: "Comercial", url: "https://m" }], TYPE_ORDER);
    expect(parsedItems(result.json)).toEqual(result.items);
  });
});

describe("CA-16 formatNit", () => {
  it.each([
    [900123456, "7", "900.123.456-7"],
    [71345902, null, "71.345.902"],
    ["1017234556", null, "1.017.234.556"],
    ["900123456", " 7 ", "900.123.456-7"],
    [900123456, "  ", "900.123.456"],
    [900123456, "", "900.123.456"],
    [123, null, "123"],
    [1000, "0", "1.000-0"],
    ["71345902.00", null, "71.345.902"],
    [900123456.0, "7", "900.123.456-7"],
    [null, null, ""],
    [null, "7", ""],
  ] as const)("formatNit(%j, %j) → %j", (nit, digit, expected) => {
    expect(formatNit(nit as string | number | null, digit as string | null)).toBe(expected);
  });
});
