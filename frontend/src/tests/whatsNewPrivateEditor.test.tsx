import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { Fragment } from "@tiptap/pm/model";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorEnriquecido, VisorEnriquecido } from "../pages/queHayDeNuevo/componentes/EditorEnriquecido";
import { safeDisplayDoc } from "../pages/queHayDeNuevo/contrato";
import type { DocEnriquecido } from "../pages/queHayDeNuevo/tipos";
import { instalarPolyfillsEditor } from "./queHayDeNuevoHelpers";

const { getBlob } = vi.hoisted(() => ({ getBlob: vi.fn() }));
vi.mock("../api/client", () => ({ api: { getBlob } }));

const IMAGE = "55d9c026-33a1-43d8-b719-34f5dad0cb2a";
const ATTACHMENT = "7fc4bf9a-5796-42b3-b2ed-298abe61e146";
const BLOB_URL = "blob:https://portal.test/fixture-media";
const UNTRUSTED_URL = "https://untrusted.invalid/media?private=fixture";
const richText: DocEnriquecido = { type: "doc", content: [{
  type: "paragraph",
  content: [
    { type: "text", text: "Conserva la negrita", marks: [{ type: "bold" }] },
    { type: "text", text: " y la cursiva", marks: [{ type: "italic" }] },
  ],
}] };

function descendants(doc: DocEnriquecido): DocEnriquecido[] {
  return [doc, ...(doc.content ?? []).flatMap(descendants)];
}

describe("Qué hay de nuevo · editor privado", () => {
  beforeAll(instalarPolyfillsEditor);
  beforeEach(() => {
    getBlob.mockReset();
    const OriginalURL = URL;
    vi.stubGlobal("URL", class extends OriginalURL {
      static createObjectURL = vi.fn(() => BLOB_URL);
      static revokeObjectURL = vi.fn();
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("conserva las marcas de texto al guardar una imagen y un adjunto verificados por ID", async () => {
    const image = new File(["fixture PNG"], "diagrama.png", { type: "image/png" });
    const pdf = new File(["fixture PDF"], "guia.pdf", { type: "application/pdf" });
    const upload = vi.fn(async (file: File, kind: "imagen" | "documento") => ({
      fileId: kind === "imagen" ? IMAGE : ATTACHMENT,
      name: file.name,
      mime: file.type,
      bytes: file.size,
      // Even extra fields in a response must never enter the saved rich-text JSON.
      url: UNTRUSTED_URL,
    }));
    const onChange = vi.fn();
    getBlob.mockResolvedValue(new Blob(["fixture PNG"], { type: "image/png" }));
    function ControlledEditor() {
      const [value, setValue] = useState(richText);
      return <EditorEnriquecido valor={value} onChange={(doc) => { setValue(doc); onChange(doc); }}
        ariaLabel="Qué cambió" perfil="medio" archivosPrivados cargarArchivo={upload} />;
    }
    const { container, unmount } = render(<ControlledEditor />);
    await screen.findByRole("textbox", { name: "Qué cambió" });
    const imageInput = container.querySelector<HTMLInputElement>('input[type="file"][accept*="image/png"]')!;
    const pdfInput = container.querySelector<HTMLInputElement>('input[type="file"][accept*="application/pdf"]')!;
    expect(imageInput).not.toBeNull();
    expect(pdfInput).not.toBeNull();
    fireEvent.change(imageInput, { target: { files: [image] } });
    expect(await screen.findByRole("img", { name: "diagrama.png" })).toHaveAttribute("src", BLOB_URL);
    fireEvent.change(pdfInput, { target: { files: [pdf] } });
    await screen.findByRole("button", { name: "Descargar guia.pdf" });

    const saved = onChange.mock.lastCall?.[0] as DocEnriquecido;
    const nodes = descendants(saved);
    expect(upload.mock.calls).toEqual([[image, "imagen"], [pdf, "documento"]]);
    expect(nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: "Conserva la negrita", marks: [{ type: "bold" }] }),
      expect.objectContaining({ type: "text", text: " y la cursiva", marks: [{ type: "italic" }] }),
      expect.objectContaining({ type: "image", attrs: expect.objectContaining({ fileId: IMAGE, alt: image.name }) }),
      expect.objectContaining({ type: "adjuntoArchivo", attrs: expect.objectContaining({ fileId: ATTACHMENT, nombre: pdf.name, tamano: pdf.size }) }),
    ]));
    expect(nodes.filter((n) => ["image", "adjuntoArchivo"].includes(n.type ?? "")).every(
      (n) => !("src" in (n.attrs ?? {})) && !("href" in (n.attrs ?? {})),
    )).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(UNTRUSTED_URL);
    expect(JSON.stringify(saved)).not.toContain(BLOB_URL);
    expect(getBlob).toHaveBeenCalledWith(`/whats-new/files/${IMAGE}`, { signal: expect.any(AbortSignal) });
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(BLOB_URL);
  });

  it("sube una imagen pegada y la inserta en el lugar del portapapeles, aunque el cursor cambie durante la carga", async () => {
    const image = new File(["fixture PNG"], "portapapeles.png", { type: "image/png" });
    const verified = { fileId: IMAGE, name: image.name, mime: image.type, bytes: image.size };
    let completeUpload!: (saved: typeof verified) => void;
    const uploadResult = new Promise<typeof verified>(resolve => { completeUpload = resolve; });
    const upload = vi.fn(() => uploadResult);
    const onChange = vi.fn();
    getBlob.mockResolvedValue(new Blob(["fixture PNG"], { type: "image/png" }));
    function ControlledEditor() {
      const [value, setValue] = useState(richText);
      return <EditorEnriquecido valor={value} onChange={(doc) => { setValue(doc); onChange(doc); }}
        ariaLabel="Qué cambió" perfil="medio" archivosPrivados cargarArchivo={upload} />;
    }
    render(<ControlledEditor />);
    const textbox = await screen.findByRole("textbox", { name: "Qué cambió" }) as HTMLElement & { editor: Editor };
    act(() => { textbox.editor.commands.setTextSelection(1 + "Conserva la negrita".length); });
    fireEvent.paste(textbox, { clipboardData: {
      files: [image],
      items: [{ kind: "file", type: image.type, getAsFile: () => image }],
      getData: () => "",
    } });
    await waitFor(() => expect(upload).toHaveBeenCalledExactlyOnceWith(image, "imagen"));
    act(() => { textbox.editor.commands.setTextSelection(1); });
    await act(async () => { completeUpload(verified); await uploadResult; });
    expect(await screen.findByRole("img", { name: "portapapeles.png" })).toHaveAttribute("src", BLOB_URL);

    const doc = onChange.mock.lastCall?.[0] as DocEnriquecido;
    const nodes = descendants(doc).filter(n => n.type === "text" || n.type === "image");
    expect(nodes).toEqual([
      expect.objectContaining({ type: "text", text: "Conserva la negrita", marks: [{ type: "bold" }] }),
      expect.objectContaining({ type: "image", attrs: expect.objectContaining({ fileId: IMAGE }) }),
      expect.objectContaining({ type: "text", text: " y la cursiva", marks: [{ type: "italic" }] }),
    ]);
    expect(JSON.stringify(doc)).not.toContain(BLOB_URL);
  });

  it("renderiza y descarga por ID privado, pero nunca pide esos archivos al mostrar el texto público", async () => {
    const input: DocEnriquecido = { type: "doc", content: [
      { type: "paragraph", content: [
        { type: "text", text: "Texto seguro", marks: [{ type: "bold" }] },
        { type: "adjuntoArchivo", attrs: { fileId: ATTACHMENT, nombre: "guia.pdf", href: UNTRUSTED_URL } },
      ] },
      { type: "image", attrs: { fileId: IMAGE, alt: "Figura privada", src: UNTRUSTED_URL } },
    ] };
    getBlob.mockImplementation((path: string) => Promise.resolve(path.endsWith(IMAGE)
      ? new Blob(["img"], { type: "image/png" }) : new Blob(["doc"], { type: "application/pdf" })));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const privateDoc = safeDisplayDoc(input, false, true);
    expect(JSON.stringify(privateDoc)).not.toContain(UNTRUSTED_URL);
    const { rerender } = render(<VisorEnriquecido valor={privateDoc} archivosPrivados />);
    expect(await screen.findByRole("img", { name: "Figura privada" })).toHaveAttribute("src", BLOB_URL);
    fireEvent.click(screen.getByRole("button", { name: "Descargar guia.pdf" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(getBlob.mock.calls.map(([path]) => path)).toEqual([
      `/whats-new/files/${IMAGE}`, `/whats-new/files/${ATTACHMENT}`,
    ]);

    const publicDoc = safeDisplayDoc(input, true, true);
    expect(JSON.stringify(publicDoc)).not.toMatch(new RegExp(`${IMAGE}|${ATTACHMENT}|untrusted\\.invalid`));
    getBlob.mockClear();
    rerender(<VisorEnriquecido valor={publicDoc} />);
    expect(await screen.findByText("Texto seguro")).toHaveProperty("tagName", "STRONG");
    expect(screen.queryByRole("img", { name: "Figura privada" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Descargar guia.pdf" })).not.toBeInTheDocument();
    expect(getBlob).not.toHaveBeenCalled();
  });

  it("inserta la imagen en la misma línea y Enter puede moverla al párrafo siguiente", async () => {
    const image = new File(["fixture"], "en-linea.png", { type: "image/png" });
    getBlob.mockResolvedValue(image);
    const initial: DocEnriquecido = { type: "doc", content: [{ type: "paragraph",
      content: [{ type: "text", text: "antes después" }] }] };
    const upload = vi.fn(async () => ({ fileId: IMAGE, name: image.name, mime: image.type, bytes: image.size }));
    render(<EditorEnriquecido valor={initial} ariaLabel="Qué cambió" perfil="medio"
      archivosPrivados imagenesEnLinea cargarArchivo={upload} />);
    const textbox = await screen.findByRole("textbox", { name: "Qué cambió" }) as HTMLElement & { editor: Editor };
    act(() => { textbox.editor.commands.setTextSelection(6); });
    fireEvent.paste(textbox, { clipboardData: { files: [image], getData: () => "" } });
    expect(await screen.findByRole("img", { name: image.name })).toBeInTheDocument();
    expect(textbox.editor.getJSON().content?.[0]?.content?.map(node => node.type)).toEqual(["text", "inlineImage", "text"]);
    expect(screen.queryByRole("button", { name: /escribir al lado/i })).not.toBeInTheDocument();
    act(() => {
      textbox.editor.commands.setTextSelection(6);
      textbox.editor.commands.splitBlock();
    });
    expect(textbox.editor.getJSON().content?.[1]?.content?.[0]?.type).toBe("inlineImage");
  });

  it("permite redimensionar una imagen privada con teclado o arrastre y conserva el ancho en vista previa sin volver a descargarla mientras edita", async () => {
    const initial: DocEnriquecido = { type: "doc", content: [
      { type: "image", attrs: { fileId: IMAGE, alt: "Diagrama redimensionable", width: 320 } },
      { type: "paragraph", content: [{ type: "text", text: "Este texto no se modifica" }] },
    ] };
    getBlob.mockResolvedValue(new Blob(["fixture"], { type: "image/png" }));
    const onChange = vi.fn<(doc: DocEnriquecido) => void>();
    function ControlledEditor() {
      const [value, setValue] = useState(initial);
      return <EditorEnriquecido valor={value} onChange={doc => { setValue(doc); onChange(doc); }}
        ariaLabel="Qué cambió" perfil="medio" archivosPrivados />;
    }
    const screenEditor = render(<ControlledEditor />);
    const original = await screen.findByRole("img", { name: "Diagrama redimensionable" });
    const handle = await screen.findByRole("slider", { name: /Redimensionar imagen/i });
    expect(original).toHaveAttribute("width", "320");
    expect(original.parentElement?.style.maxWidth).toBe("");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    await waitFor(() => expect(original).toHaveAttribute("width", "304"));

    class PointerEventForTest extends MouseEvent {
      pointerId: number;
      isPrimary: boolean;
      constructor(type: string, options: PointerEventInit) {
        super(type, options);
        this.pointerId = options.pointerId ?? 0;
        this.isPrimary = options.isPrimary ?? true;
      }
    }
    vi.stubGlobal("PointerEvent", PointerEventForTest);
    Object.assign(handle, { setPointerCapture: vi.fn() });
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 7, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 478, pointerId: 7 });
    expect(original).toHaveAttribute("width", "382");
    // Rotation/reflow can cancel a drag; the in-progress size was not written.
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(handle, { clientX: 478, pointerId: 7 });
    expect(handle.setPointerCapture).toHaveBeenCalledWith(7);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    fireEvent.pointerDown(handle, { clientX: 478, pointerId: 8, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 540, pointerId: 8 });
    fireEvent.pointerCancel(handle, { pointerId: 8 });
    expect(original).toHaveAttribute("width", "382");
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(getBlob).toHaveBeenCalledTimes(1);

    const saved = onChange.mock.lastCall![0];
    expect(descendants(saved)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "image", attrs: expect.objectContaining({ fileId: IMAGE, width: 382, height: null }) }),
      expect.objectContaining({ type: "text", text: "Este texto no se modifica" }),
    ]));
    expect(JSON.stringify(saved)).not.toContain(BLOB_URL);
    screenEditor.unmount();
    render(<VisorEnriquecido valor={safeDisplayDoc(saved, false, true)} archivosPrivados />);
    expect(await screen.findByRole("img", { name: "Diagrama redimensionable" })).toHaveAttribute("width", "382");
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  it("limita una imagen sin ancho guardado a 640px sin agrandar imágenes pequeñas", async () => {
    getBlob.mockResolvedValue(new Blob(["fixture"], { type: "image/png" }));
    const value: DocEnriquecido = { type: "doc", content: [
      { type: "image", attrs: { fileId: IMAGE, alt: "Diagrama pegado" } },
    ] };
    render(<EditorEnriquecido valor={value} perfil="medio" archivosPrivados />);
    const image = await screen.findByRole("img", { name: "Diagrama pegado" });
    const handle = await screen.findByRole("slider", { name: /Redimensionar imagen/i });
    expect(image).not.toHaveAttribute("width");
    expect(image.parentElement?.style.maxWidth).toBe("min(100%, 640px)");
    Object.defineProperty(image, "naturalWidth", { value: 240, configurable: true });
    fireEvent.load(image);
    expect(handle).toHaveAttribute("aria-valuenow", "240");
    Object.defineProperty(image, "naturalWidth", { value: 1280 });
    fireEvent.load(image);
    expect(handle).toHaveAttribute("aria-valuenow", "640");
  });

  it("solo deja pasar al visor privado un ancho numérico en el rango admitido por el API", () => {
    const input = (width: unknown): DocEnriquecido => ({ type: "doc", content: [
      { type: "image", attrs: { fileId: IMAGE, alt: "Figura privada", width } },
    ] });
    for (const width of ["300", -1, 15, 16.2, 2001, Infinity]) {
      expect(safeDisplayDoc(input(width), false, true)?.content?.[0].attrs).not.toHaveProperty("width");
    }
    expect(safeDisplayDoc(input(640), false, true)?.content?.[0].attrs).toHaveProperty("width", 640);
    expect(safeDisplayDoc(input(640), true, true)?.content).toEqual([]);
  });

  it("permite escribir al lado de una imagen conservada y que Enter continúe debajo sin sobrescribir texto existente", async () => {
    getBlob.mockResolvedValue(new Blob(["fixture"], { type: "image/png" }));
    const input: DocEnriquecido = { type: "doc", content: [
      { type: "image", attrs: { fileId: IMAGE, alt: "Diagrama", width: 320 } },
      { type: "paragraph", content: [{ type: "text", text: "Texto histórico" }] },
    ] };
    const changes = vi.fn<(doc: DocEnriquecido) => void>();
    function ControlledEditor() {
      const [value, setValue] = useState(input);
      return <EditorEnriquecido valor={value} onChange={doc => { setValue(doc); changes(doc); }}
        ariaLabel="Qué cambió" perfil="medio" archivosPrivados />;
    }
    const ui = render(<ControlledEditor />);
    const textbox = await screen.findByRole("textbox", { name: "Qué cambió" }) as HTMLElement & { editor: Editor };
    fireEvent.click(await screen.findByRole("button", { name: "Escribir al lado de la imagen: Diagrama" }));
    expect(textbox).toHaveFocus();
    expect(textbox.editor.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(textbox.editor.state.selection.$from.node(1).type.name).toBe("imageWithText");
    const paired = Fragment.from(textbox.editor.state.doc.firstChild!);
    expect(textbox.editor.schema.topNodeType.validContent(paired)).toBe(true);
    expect(textbox.editor.schema.nodes.blockquote.validContent(paired)).toBe(false);
    act(() => {
      textbox.editor.commands.insertContent({ type: "text", text: "Nota al lado", marks: [{ type: "bold" }] });
    });
    expect(fireEvent.keyDown(textbox, { key: "Enter" })).toBe(false);
    expect(textbox.editor.state.selection.$from.depth).toBe(1);
    act(() => { textbox.editor.commands.insertContent("Continúa debajo"); });
    const saved = changes.mock.lastCall![0];
    expect(saved.content).toEqual([
      { type: "imageWithText", content: [
        expect.objectContaining({ type: "image", attrs: expect.objectContaining({ fileId: IMAGE, width: 320 }) }),
        { type: "paragraph", content: [{ type: "text", text: "Nota al lado", marks: [{ type: "bold" }] }] },
      ] },
      { type: "paragraph", content: [{ type: "text", text: "Continúa debajo" }] },
      { type: "paragraph", content: [{ type: "text", text: "Texto histórico" }] },
    ]);
    expect(JSON.stringify(saved)).not.toContain(BLOB_URL);
    expect(JSON.stringify(safeDisplayDoc(saved, true, true))).not.toContain("Nota al lado");
    ui.unmount();
    render(<VisorEnriquecido valor={safeDisplayDoc(saved, false, true)} archivosPrivados />);
    const figure = (await screen.findByRole("img", { name: "Diagrama" })).closest(".qhdn-imagen-con-texto");
    expect(figure).toContainElement(screen.getByText("Nota al lado"));
    expect(figure).not.toContainElement(screen.getByText("Continúa debajo"));
    expect(screen.queryByRole("button", { name: /Escribir al lado/ })).not.toBeInTheDocument();
  });

  it("al quitar solo la imagen deja su texto como un párrafo normal y no repite la descarga", async () => {
    getBlob.mockResolvedValue(new Blob(["fixture"], { type: "image/png" }));
    const value: DocEnriquecido = { type: "doc", content: [{
      type: "imageWithText", content: [
        { type: "image", attrs: { fileId: IMAGE, alt: "Imagen acompañada" } },
        { type: "paragraph", content: [{ type: "text", text: "No borrar este texto" }] },
      ],
    }] };
    const changes = vi.fn();
    render(<EditorEnriquecido valor={value} onChange={changes} ariaLabel="Qué cambió" perfil="medio" archivosPrivados />);
    const textbox = await screen.findByRole("textbox", { name: "Qué cambió" }) as HTMLElement & { editor: Editor };
    await screen.findByRole("img", { name: "Imagen acompañada" });
    expect(screen.queryByRole("button", { name: /Escribir al lado/ })).not.toBeInTheDocument();
    await act(async () => {
      textbox.editor.commands.setNodeSelection(1);
      expect(fireEvent.keyDown(textbox, { key: "Delete" })).toBe(false);
    });
    const saved = changes.mock.lastCall![0] as DocEnriquecido;
    expect(saved.content?.[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "No borrar este texto" }] });
    expect(descendants(saved).some(n => n.type === "image" || n.type === "imageWithText")).toBe(false);
    await waitFor(() => expect(screen.queryByRole("img", { name: "Imagen acompañada" })).not.toBeInTheDocument());
    expect(getBlob).toHaveBeenCalledTimes(1);
  });
});
