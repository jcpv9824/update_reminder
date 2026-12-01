import { describe, expect, it } from "vitest";
import { DraftInSchema, decidePublish, decideSaveDraft, missingFieldsForPublish } from "../lib/whatsNewCommands";
import { normalizeRoutes } from "../lib/whatsNewRoutes";
import { context, entry } from "./whatsNewCommands.test";

const draft = () => ({ ...entry(), status: "borrador" as const, developerId: context().actor.id });
const route = { via: "texto" as const, viaText: "  Menú   principal ", submenus: ["Ventas"], option: "Facturas" };

describe("What's New systems and route contract", () => {
  it("canonicalizes a system set and maintains the compatibility scalar", () => {
    const input = DraftInSchema.parse({ systems: ["sag_admin", "sag_web", "sag_clasico", "sag_web"] });
    const result = decideSaveDraft(context(), draft(), input);
    expect(result.effects).toContainEqual({ kind: "systems.replace", systems: ["sag_web", "sag_clasico", "sag_admin"] });
    expect(result.effects).toContainEqual(expect.objectContaining({ kind: "entry.patch", patch: expect.objectContaining({ system: "sag_web" }) }));
  });
  it("has no default system, preserves omitted systems, and explicitly clears a set", () => {
    expect(DraftInSchema.parse({})).not.toHaveProperty("systems");
    expect(decideSaveDraft(context(), draft(), {}).effects.some(e => e.kind === "systems.replace")).toBe(false);
    const result = decideSaveDraft(context(), draft(), DraftInSchema.parse({ systems: [] }));
    expect(result.effects).toContainEqual({ kind: "systems.replace", systems: [] });
    expect(result.result.missingFields).toContain("systems");
    expect(result.effects).toContainEqual(expect.objectContaining({ kind: "entry.patch", patch: expect.objectContaining({ system: null }) }));
  });
  it("accepts scalar clients, rejects contradictory mirror values, and normalizes rediseno input only", () => {
    expect(decideSaveDraft(context(), draft(), DraftInSchema.parse({ system: "sag_admin" })).effects)
      .toContainEqual({ kind: "systems.replace", systems: ["sag_admin"] });
    expect(DraftInSchema.safeParse({ systems: ["sag_admin"], system: "sag_web" }).success).toBe(false);
    expect(DraftInSchema.parse({ type: "rediseno" }).type).toBe("mejora");
    const old = { ...draft(), type: "rediseno" as const };
    expect(decideSaveDraft(context(), old, {}).effects.find(e => e.kind === "entry.patch"))
      .toMatchObject({ patch: {} });
    expect(old.type).toBe("rediseno");
  });
  it("rejects an old draft write that cannot round-trip multiple systems or SAG Admin", () => {
    const legacy = DraftInSchema.parse({ system: "sag_web" });
    for (const systems of [["sag_web", "sag_clasico"], ["sag_admin"]] as const) {
      const state = { ...draft(), systems: [...systems], routes: [] };
      expect(() => decideSaveDraft(context(), state, legacy)).toThrow(
        expect.objectContaining({ status: 409 }),
      );
      expect(() => decideSaveDraft(context(), state, { systems: ["sag_web"] })).not.toThrow();
    }
  });
  it("rejects old clients replacing manual routes, but accepts their historical preset edits", () => {
    const preset = { ...entry().routes[0], option: "Otra opción" };
    const oldPut = DraftInSchema.parse({ system: "sag_clasico", routes: [preset] });
    expect(() => decideSaveDraft(context(), { ...draft(), routes: [route] }, oldPut)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => decideSaveDraft(context(), { ...draft(), system: "sag_clasico" }, oldPut)).not.toThrow();
    const oldBlank = DraftInSchema.parse({ system: null, routes: [{ ...preset, submenus: [""], option: "" }] });
    expect(() => decideSaveDraft(context(), { ...draft(), system: null, routes: [] }, oldBlank)).not.toThrow();
  });
  it("normalizes free first-level text and includes it in duplicate detection", () => {
    expect(normalizeRoutes([route], "publish")[0]).toMatchObject({ via: "texto", viaText: "Menú principal", displayText: "Menú principal › Ventas › Facturas", levelCount: 3 });
    expect(() => normalizeRoutes([route, { ...route, viaText: "menu principal" }], "publish")).toThrow("iguales");
    expect(() => normalizeRoutes([{ ...route, viaText: "" }], "publish")).toThrow();
    expect(() => normalizeRoutes([{ ...route, viaText: "<script>" }], "draft")).toThrow();
  });
  it("saves a blank free-route placeholder before systems selection but cannot publish it", () => {
    const blank = { via: "texto" as const, viaText: "", submenus: [""], option: "" };
    const state = { ...draft(), system: null, routes: [] };
    const input = DraftInSchema.parse({ systems: [], routes: [blank] });
    const result = decideSaveDraft(context(), state, input);
    expect(result.effects).toContainEqual({ kind: "routes.replace", routes: [expect.objectContaining({ via: "texto", viaText: "", complete: false })] });
    expect(result.result.missingFields).toEqual(expect.arrayContaining(["systems", "routes"]));
    expect(() => normalizeRoutes([blank], "publish")).toThrow();
    expect(() => decideSaveDraft(context(), state, DraftInSchema.parse({ systems: [], routes: [route] }))).toThrow("Seleccione los sistemas");
  });
  it.each([{ systems: ["sag_admin"] }, { systems: ["sag_clasico"] }, { systems: ["sag_web", "sag_admin"] }])("requires free via for changed non-web-only routes %j", ({ systems }) => {
    const state = { ...draft(), routes: [] };
    const input = DraftInSchema.parse({ systems, routes: [route] });
    expect(decideSaveDraft(context(), state, input).effects).toContainEqual(expect.objectContaining({ kind: "routes.replace" }));
    expect(() => decideSaveDraft(context(), state, DraftInSchema.parse({ systems, routes: [entry().routes[0]] }))).toThrow();
  });
  it("requires fixed via for changed web-only routes but preserves unchanged legacy routes", () => {
    expect(() => decideSaveDraft(context(), draft(), DraftInSchema.parse({ systems: ["sag_web"], routes: [route] }))).toThrow();
    const legacy = { ...draft(), system: "sag_clasico" as const };
    expect(() => decideSaveDraft(context(), legacy, DraftInSchema.parse({ routes: legacy.routes }))).not.toThrow();
    expect(() => decidePublish(context(), legacy)).not.toThrow();
  });
  it("does not require Support but validates an optional active Support assignment", () => {
    const state = { ...draft(), type: "nuevo" as const, clientName: "Cliente canónico" };
    expect(missingFieldsForPublish(state)).not.toContain("initialTesterId");
    expect(() => decidePublish(context(), state)).not.toThrow();
    const ctx = context();
    ctx.users.set("support", { id: "support", displayName: "Soporte", active: false, areas: ["soporte"] });
    expect(() => decideSaveDraft(ctx, state, { initialTesterId: "support" })).toThrow();
    ctx.users.get("support")!.active = true; ctx.users.get("support")!.areas = ["desarrollo"];
    expect(() => decideSaveDraft(ctx, state, { initialTesterId: "support" })).toThrow();
    ctx.users.get("support")!.areas = ["soporte"];
    expect(() => decideSaveDraft(ctx, state, { initialTesterId: "support" })).not.toThrow();
  });
});
