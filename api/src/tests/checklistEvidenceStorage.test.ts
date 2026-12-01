import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fake = vi.hoisted(() => ({ send: vi.fn(), signed: vi.fn(), blobKey: vi.fn(), upload: vi.fn(), properties: vi.fn(), download: vi.fn(), remove: vi.fn() }));
vi.mock("@aws-sdk/client-s3", async (original) => ({ ...await original<typeof import("@aws-sdk/client-s3")>(), S3Client: class { middlewareStack = { addRelativeTo() {} }; send = fake.send; destroy() {} } }));
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: fake.signed }));
vi.mock("@azure/identity", () => ({ DefaultAzureCredential: class {} }));
vi.mock("@azure/storage-blob", async (original) => ({ ...await original<typeof import("@azure/storage-blob")>(), BlobServiceClient: class {
  getContainerClient(container: string) {
    const locate = (key: string) => {
      fake.blobKey(container, key);
      return { uploadData: fake.upload, getProperties: fake.properties, download: fake.download, deleteIfExists: fake.remove };
    };
    return { getBlockBlobClient: locate, getBlobClient: locate };
  }
} }));
import { prepareChecklistPrivateObject, storeChecklistPrivateObject, readChecklistPrivateObjectBuffer, deleteChecklistPrivateObject } from "../lib/objectStorage";
const id = "11111111-1111-4111-8111-111111111111", bytes = Buffer.from("test bytes"), hash = createHash("sha256").update(bytes).digest("hex");
const s3 = { storageProvider: "s3" as const, storageBucket: "private-fixture", storageObjectKey: `checklists/${id}/payload.bin` };
const azure = { storageProvider: "azure_blob" as const, storageContainer: "private-fixture", storageBlobName: `checklists/${id}/payload.bin` };
describe("Checklists provider adapter · SDKs simulados, sin red ni credenciales reales", () => {
  beforeEach(() => {
    Object.values(fake).forEach((fn) => fn.mockReset());
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "production");
    vi.stubEnv("OBJECT_STORAGE_PROVIDER", "seaweedfs"); vi.stubEnv("OBJECT_STORAGE_PREFIX", "fixture");
    vi.stubEnv("SEAWEEDFS_ENDPOINT", "https://storage.example.invalid"); vi.stubEnv("SEAWEEDFS_BUCKET", "private-fixture");
    vi.stubEnv("SEAWEEDFS_ACCESS_KEY_ID", "fixture"); vi.stubEnv("SEAWEEDFS_SECRET_ACCESS_KEY", "fixture"); vi.stubEnv("SEAWEEDFS_REGION", "us-east-1");
    vi.stubEnv("SEAWEEDFS_FORCE_PATH_STYLE", "true"); vi.stubEnv("OBJECT_STORAGE_SIGNED_URL_SECONDS", "300");
    vi.stubEnv("AZURE_BLOB_STORAGE_ACCOUNT_URL", "https://fixtureaccount.blob.core.windows.net"); vi.stubEnv("AZURE_BLOB_STORAGE_CONTAINER", "private-fixture");
    vi.stubEnv("PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL", ""); vi.stubEnv("PUBLIC_DOWNLOADS_STORAGE_CONTAINER", "");
  });
  afterEach(() => vi.unstubAllEnvs());
  it("prepara un namespace cerrado por UUID/sufijo, sin nombre de usuario ni URL firmada", () => {
    expect(prepareChecklistPrivateObject(id, ".bin")).toEqual(s3); expect(fake.signed).not.toHaveBeenCalled();
    expect(() => prepareChecklistPrivateObject("../../other", ".bin")).toThrow();
    expect(() => prepareChecklistPrivateObject(id, ".html")).toThrow();
  });
  it("escribe una vez con IfNoneMatch y verifica HEAD tamaño/hash antes de confirmar", async () => {
    fake.send.mockResolvedValueOnce({}).mockResolvedValueOnce({ ContentLength: bytes.length, ContentType: "application/octet-stream", Metadata: { sha256: hash } });
    await storeChecklistPrivateObject(s3, bytes, hash, "application/octet-stream");
    expect(fake.send.mock.calls[0][0].input).toMatchObject({ Key: s3.storageObjectKey, Body: bytes, IfNoneMatch: "*" });
    expect(fake.send).toHaveBeenCalledTimes(2); expect(fake.signed).not.toHaveBeenCalled();
  });
  it("rechaza metadatos remotos distintos y un cambio de proveedor entre reservar y escribir", async () => {
    fake.send.mockResolvedValueOnce({}).mockResolvedValueOnce({ ContentLength: bytes.length + 1 });
    await expect(storeChecklistPrivateObject(s3, bytes, hash, "application/octet-stream")).rejects.toThrow("verification");
    fake.send.mockClear(); vi.stubEnv("OBJECT_STORAGE_PROVIDER", "azure_blob");
    await expect(storeChecklistPrivateObject(s3, bytes, hash, "application/octet-stream")).rejects.toThrow("provider changed");
    expect(fake.send).not.toHaveBeenCalled();
  });
  it("lee un localizador S3 histórico aunque el destino nuevo sea Azure; valida longitud y hash", async () => {
    vi.stubEnv("OBJECT_STORAGE_PROVIDER", "azure_blob");
    fake.send.mockResolvedValueOnce({ ContentLength: bytes.length, ETag: '"v1"' }).mockResolvedValueOnce({ Body: Readable.from([bytes]) });
    expect(await readChecklistPrivateObjectBuffer(s3, bytes.length, hash)).toEqual(bytes);
    expect(fake.send.mock.calls[1][0].input.IfMatch).toBe('"v1"'); expect(fake.signed).not.toHaveBeenCalled();
  });
  it("lee Azure por el proveedor guardado aunque el destino nuevo sea SeaweedFS", async () => {
    fake.properties.mockResolvedValue({ contentLength: bytes.length, etag: '"v1"' }); fake.download.mockResolvedValue({ readableStreamBody: Readable.from([bytes]) });
    expect(await readChecklistPrivateObjectBuffer(azure, bytes.length, hash)).toEqual(bytes); expect(fake.send).not.toHaveBeenCalled();
  });
  it("rechaza hash remoto incorrecto y ubicaciones que no pertenecen a Checklists", async () => {
    fake.send.mockResolvedValueOnce({ ContentLength: bytes.length }).mockResolvedValueOnce({ Body: Readable.from([bytes]) });
    await expect(readChecklistPrivateObjectBuffer(s3, bytes.length, "0".repeat(64))).rejects.toThrow("integrity");
    fake.send.mockClear();
    await expect(deleteChecklistPrivateObject({ ...s3, storageObjectKey: "content/saved-object" })).rejects.toThrow(); expect(fake.send).not.toHaveBeenCalled();
  });
  it("el borrado de un tombstone es idempotente ante 404, sin firmar/enumerar objetos", async () => {
    fake.send.mockRejectedValue({ statusCode: 404 }); expect(await deleteChecklistPrivateObject(s3)).toBe(true);
    expect(fake.send).toHaveBeenCalledTimes(1); expect(fake.signed).not.toHaveBeenCalled();
  });
  it("QA guarda la clave lógica de 085 y limita todas las operaciones al prefijo físico seleccionado", async () => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("OBJECT_STORAGE_PREFIX", "PortalSAGWeb-TEST");
    expect(prepareChecklistPrivateObject(id, ".bin")).toEqual(s3);
    fake.send.mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ContentLength: bytes.length, ContentType: "application/octet-stream", Metadata: { sha256: hash } })
      .mockResolvedValueOnce({ ContentLength: bytes.length })
      .mockResolvedValueOnce({ Body: Readable.from([bytes]) })
      .mockResolvedValue({});
    await storeChecklistPrivateObject(s3, bytes, hash, "application/octet-stream");
    await expect(readChecklistPrivateObjectBuffer(s3, bytes.length, hash)).resolves.toEqual(bytes);
    await expect(deleteChecklistPrivateObject(s3)).resolves.toBe(true);
    expect(fake.send).toHaveBeenCalledTimes(6);
    expect(fake.send.mock.calls.map(([command]) => command.constructor.name)).toEqual([
      "PutObjectCommand", "HeadObjectCommand", "HeadObjectCommand", "GetObjectCommand", "HeadObjectCommand", "DeleteObjectCommand",
    ]);
    expect(fake.send.mock.calls.every(([{ input }]) => input.Key === `PortalSAGWeb-TEST/${s3.storageObjectKey}`)).toBe(true);
    expect(fake.signed).not.toHaveBeenCalled();
  });
  it("QA no busca un objeto histórico fuera del prefijo ni certifica su eliminación al recibir 404", async () => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("OBJECT_STORAGE_PREFIX", "PortalSAGWeb-TEST/qa");
    fake.send.mockRejectedValue({ statusCode: 404 });
    await expect(deleteChecklistPrivateObject(s3)).resolves.toBe(false);
    await expect(readChecklistPrivateObjectBuffer(s3, bytes.length, hash)).rejects.toMatchObject({ statusCode: 404 });
    expect(fake.send).toHaveBeenCalledTimes(2);
    expect(fake.send.mock.calls.every(([command]) => command.constructor.name === "HeadObjectCommand" &&
      command.input.Key === `PortalSAGWeb-TEST/qa/${s3.storageObjectKey}`)).toBe(true);
  });
  it("QA aplica el mismo aislamiento para Blob y no permite contenedores ajenos", async () => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("OBJECT_STORAGE_PROVIDER", "azure_blob");
    vi.stubEnv("OBJECT_STORAGE_PREFIX", "PortalSAGWeb-TEST");
    expect(prepareChecklistPrivateObject(id, ".bin")).toEqual(azure);
    await expect(deleteChecklistPrivateObject({ ...azure, storageContainer: "other-container" })).rejects.toThrow(/almacenamiento QA/);
    expect(fake.blobKey).not.toHaveBeenCalled();
    fake.properties.mockResolvedValue({ contentLength: bytes.length, contentType: "application/octet-stream", metadata: { sha256: hash } });
    fake.download.mockResolvedValue({ readableStreamBody: Readable.from([bytes]) });
    fake.remove.mockResolvedValue({ succeeded: false });
    await storeChecklistPrivateObject(azure, bytes, hash, "application/octet-stream");
    await expect(readChecklistPrivateObjectBuffer(azure, bytes.length, hash)).resolves.toEqual(bytes);
    await expect(deleteChecklistPrivateObject(azure)).resolves.toBe(false);
    expect(fake.blobKey.mock.calls).toEqual(Array.from({ length: 4 }, () => ["private-fixture", `PortalSAGWeb-TEST/${azure.storageBlobName}`]));
    expect(fake.send).not.toHaveBeenCalled();
  });
});
