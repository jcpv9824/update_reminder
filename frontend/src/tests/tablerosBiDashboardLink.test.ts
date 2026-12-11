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
  caracteres: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.",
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

describe("normalizeDashboardUrl · casos propios de ESPEC §16.2 (hallazgo M1)", () => {
  // Cada enlace cumple todas las demás reglas: solo falla la que se prueba.
  it("carácter fuera del conjunto permitido (\", <, >, \\, `, {, }, |, ^) → «caracteres no permitidos»", () => {
    for (const bad of ['"', "<", ">", "\\", "`", "{", "}", "|", "^"]) {
      const result = normalizeDashboardUrl(`${OK}&x=a${bad}b`);
      expect(result.error, JSON.stringify(bad)).toBe(MSG.caracteres);
    }
  });

  it("carácter de control dentro del enlace → «caracteres no permitidos»", () => {
    for (const control of ["\u0001", "\u001f", "\u007f"]) {
      expect(normalizeDashboardUrl(`${OK}&x=a${control}b`).error, JSON.stringify(control)).toBe(MSG.caracteres);
    }
  });

  it("la comilla simple conserva su propio mensaje (§5 paso 7)", () => {
    expect(normalizeDashboardUrl(`${OK}&x=a'b`).error).toBe(MSG.comilla);
  });

  it("puerto explícito o usuario/contraseña en el enlace → «No es un enlace de Power BI.»", () => {
    expect(normalizeDashboardUrl(`https://app.powerbi.com:8443/view?r=${R}`).error).toBe(MSG.noPowerBi);
    expect(normalizeDashboardUrl(`https://usuario:clave@app.powerbi.com/view?r=${R}`).error).toBe(MSG.noPowerBi);
    expect(normalizeDashboardUrl(`https://usuario@app.powerbi.com/view?r=${R}`).error).toBe(MSG.noPowerBi);
  });

  it("«/view?» o «r» solo en el fragmento # no cuentan", () => {
    expect(normalizeDashboardUrl(`https://app.powerbi.com/groups/me/reports/abc#/view?r=${R}`).error).toBe(MSG.edicion);
    expect(normalizeDashboardUrl(`https://app.powerbi.com/groups/me/reports/abc#/reportEmbed?reportId=1`).error).toBe(MSG.edicion);
    expect(normalizeDashboardUrl(`https://app.powerbi.com/view?pageName=ReportSection#r=${R}`).error).toBe(MSG.sinR);
  });

  it("el valor devuelto es el href normalizado (parsed.href)", () => {
    expect(normalizeDashboardUrl(`https://APP.PowerBI.com/view?r=${R}`)).toStrictEqual({ url: OK, error: null });
    expect(normalizeDashboardUrl(`http://APP.POWERBI.COM/view?r=${R}`)).toStrictEqual({ url: OK, error: null });
    const embed = "https://app.powerbi.com/reportEmbed?reportId=11111111-1111-1111-1111-111111111111&autoAuth=true";
    expect(normalizeDashboardUrl(embed.replace("app.powerbi.com", "App.PowerBI.com"))).toStrictEqual({ url: embed, error: null });
    for (const input of [OK, `https://APP.PowerBI.com/view?r=${R}&pageName=ReportSection#x`, `https://powerbi.com/view?r=${R}`]) {
      const { url, error } = normalizeDashboardUrl(input);
      expect(error).toBeNull();
      expect(url).toBe(new URL(url).href);
    }
  });
});
