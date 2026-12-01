import { describe, expect, it, vi } from "vitest";
import { createPendingImages } from "../pages/queHayDeNuevo/componentes/imagenesPendientes";

describe("Imágenes de un borrador sin guardar", () => {
  it("keeps the image between text locally; bootstrap contains only persisted references", async () => {
    const staged = createPendingImages();
    const f = new File(["png fixture"], "a.png", { type: "image/png" });
    const image = staged.add(f);
    const doc = { type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "antes" }, { type: "inlineImage", attrs: { fileId: image.fileId, width: 120 } }, { type: "text", text: "después" },
    ] }] };
    expect(staged.file(image.fileId)).toBe(f);
    expect(staged.withoutPending(doc)?.content?.[0].content?.map(n => n.text)).toEqual(["antes", "después"]);
    const uploaded = { ...image, fileId: "11111111-1111-4111-8111-111111111111" };
    const upload = vi.fn().mockRejectedValueOnce(new Error("sin red")).mockResolvedValue(uploaded);
    await expect(staged.resolve(doc, upload)).rejects.toThrow("sin red");
    expect(staged.file(image.fileId)).toBe(f);
    const result = await staged.resolve(doc, upload);
    expect(result?.content?.[0].content?.[1].attrs).toEqual({ fileId: uploaded.fileId, width: 120 });
    expect(upload.mock.calls[0]).toEqual(upload.mock.calls[1]);
    await staged.resolve(doc, upload);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(doc.content[0].content[1].attrs?.fileId).toBe(image.fileId);
  });

  it("renews an uncommitted upload after an overnight failure but retains committed references", async () => {
    let now = 0;
    const time = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const staged = createPendingImages();
      const image = staged.add(new File(["fixture"], "image.png", { type: "image/png" }));
      const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "inlineImage", attrs: { fileId: image.fileId } }] }] };
      const upload = vi.fn().mockResolvedValue(image);
      await staged.resolve(doc, upload);
      now += 24 * 3600_000;
      await staged.resolve(doc, upload);
      expect(upload.mock.calls[0][1]).not.toBe(upload.mock.calls[1][1]);
      staged.committed(doc);
      now += 24 * 3600_000;
      await staged.resolve(doc, upload);
      expect(upload).toHaveBeenCalledTimes(2);
    } finally { time.mockRestore(); }
  });
});
