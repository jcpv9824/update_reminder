import { expect, it } from "vitest";
import { catalogRecovery } from "../hooks/catalogRecovery";

it("limita la recuperación a dos lecturas para publicaciones incompletas vacías", () => {
  expect([1,2,3,4].map(n => catalogRecovery("success", n, true, 0))).toEqual([45000,90000,false,false]);
  expect(catalogRecovery("error",1,true,0)).toBe(false);
  expect(catalogRecovery("success",1,false,0)).toBe(false);
  expect(catalogRecovery("success",1,true,1)).toBe(false);
});
