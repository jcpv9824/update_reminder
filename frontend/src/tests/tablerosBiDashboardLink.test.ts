import { describe, expect, it } from "vitest";
import urlCases from "../../../docs/tableros-bi/url-cases.json";
import { normalizeDashboardUrl } from "../pages/tablerosBi/dashboardLink";

/*
  QA · CA-06: normalizeDashboardUrl del frontend es copia exacta de la del API (ESPEC §5).
  Tabla compartida con la prueba del API: docs/tableros-bi/url-cases.json
  ({ cases: [{ name, input, url, error }] }). Regla del archivo: error=null → url exacto;
  error con texto → mensaje exacto y, si url no es null, también ese url.
*/

type UrlCase = { name: string; input: string; url: string | null; error: string | null };
const sharedCases: UrlCase[] = urlCases.cases;

const MSG = {
  vacio: "Pegue el enlace del tablero.",
  https: "El enlace debe empezar por https://",
  noPowerBi: "No es un enlace de Power BI.",
  edicion: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
  sinR: "Le falta el código del informe (r=...).",
  comilla: "El enlace no puede tener comillas simples.",
};

const R = "eyJrIjoiMTExMTExMTEtMTExMS0xMTExLTExMTEtMTExMTExMTExMTExIiwidCI6IjIyMjIyMjIyLTIyMjItMjIyMi0yMjIyLTIyMjIyMjIyMjIyMiJ9";
const OK = `https://app.powerbi.com/view?r=${R}`;

describe("normalizeDashboardUrl · tabla compartida con el API (CA-06)", () => {
  it("url-cases.json tiene al menos 12 casos", () => {
    expect(sharedCases.length).toBeGreaterThanOrEqual(12);
  });

  it.each(sharedCases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const result = normalizeDashboardUrl(c.input);
    expect(result.error).toBe(c.error);
    if (c.error === null || c.url !== null) expect(result.url).toBe(c.url);
    expect(Object.keys(result).sort()).toEqual(["error", "url"]);
  });
});

describe("normalizeDashboardUrl · casos propios derivados de ESPEC §5", () => {
  it("§5.1–2 vacío o solo espacios / invisibles → «Pegue el enlace del tablero.»", () => {
    expect(normalizeDashboardUrl("").error).toBe(MSG.vacio);
    expect(normalizeDashboardUrl("   \u00a0\u200b\ufeff ").error).toBe(MSG.vacio);
  });

  it("§5.1 y §5.3 quita invisibles, NBSP, comillas tipográficas, espacios internos y cambia http:// por https://", () => {
    const raw = `\u200b\u00a0“http://app.powerbi.com/view?r=${R.slice(0, 20)} ${R.slice(20)}”\u2060 `;
    expect(normalizeDashboardUrl(raw)).toStrictEqual({ url: OK, error: null });
  });

  it("§5.1 quita <> y «» de los extremos", () => {
    expect(normalizeDashboardUrl(`<${OK}>`)).toStrictEqual({ url: OK, error: null });
    expect(normalizeDashboardUrl(`«${OK}»`)).toStrictEqual({ url: OK, error: null });
  });

  it("§5.3 no empieza por https:// → «El enlace debe empezar por https://»", () => {
    expect(normalizeDashboardUrl(`ftp://app.powerbi.com/view?r=${R}`).error).toBe(MSG.https);
    expect(normalizeDashboardUrl(`app.powerbi.com/view?r=${R}`).error).toBe(MSG.https);
  });

  it("§5.4 host que no es powerbi.com ni *.powerbi.com → «No es un enlace de Power BI.»", () => {
    expect(normalizeDashboardUrl(`https://ejemplo.com/view?r=${R}`).error).toBe(MSG.noPowerBi);
    expect(normalizeDashboardUrl(`https://powerbi.com.ejemplo.com/view?r=${R}`).error).toBe(MSG.noPowerBi);
    expect(normalizeDashboardUrl(`https://falsopowerbi.com/view?r=${R}`).error).toBe(MSG.noPowerBi);
    expect(normalizeDashboardUrl(`https://powerbi.com/view?r=${R}`).error).toBeNull();
    expect(normalizeDashboardUrl(`https://APP.PowerBI.com/view?r=${R}`).error).toBeNull();
  });

  it("§5.5 enlace de edición (sin /view? ni /reportembed?) → mensaje de EDICIÓN", () => {
    expect(normalizeDashboardUrl("https://app.powerbi.com/groups/me/reports/abc").error).toBe(MSG.edicion);
    expect(normalizeDashboardUrl("https://app.powerbi.com/groups/me/reports/abc/ReportSection").error).toBe(MSG.edicion);
  });

  it("§5.5 /reportEmbed? es válido (sin distinguir mayúsculas)", () => {
    const embed = "https://app.powerbi.com/reportEmbed?reportId=11111111-1111-1111-1111-111111111111&autoAuth=true";
    expect(normalizeDashboardUrl(embed)).toStrictEqual({ url: embed, error: null });
  });

  it("§5.6 /view? sin parámetro r no vacío → «Le falta el código del informe (r=...).»", () => {
    expect(normalizeDashboardUrl("https://app.powerbi.com/view?pageName=ReportSection").error).toBe(MSG.sinR);
    expect(normalizeDashboardUrl("https://app.powerbi.com/view?r=").error).toBe(MSG.sinR);
  });

  it("§5.7 comilla simple interna → «El enlace no puede tener comillas simples.»", () => {
    expect(normalizeDashboardUrl(`https://app.powerbi.com/view?r=${R}&x=a'b`).error).toBe(MSG.comilla);
  });

  it("§5.8 enlace de publicación correcto → {url, error:null} sin cambios", () => {
    expect(normalizeDashboardUrl(OK)).toStrictEqual({ url: OK, error: null });
    expect(normalizeDashboardUrl(`  '${OK}'  `)).toStrictEqual({ url: OK, error: null });
  });
});
