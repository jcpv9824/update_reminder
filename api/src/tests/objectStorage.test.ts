import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const awsMocks = vi.hoisted(() => ({
  clientConfigs: [] as Array<Record<string, unknown>>,
  send: vi.fn(),
  signedUrl: vi.fn(),
  addRelativeTo: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      middlewareStack = { addRelativeTo: awsMocks.addRelativeTo };
      constructor(config: Record<string, unknown>) {
        awsMocks.clientConfigs.push(config);
      }

      send(command: unknown) {
        return awsMocks.send(command);
      }

      destroy() {}
    },
  };
});

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: awsMocks.signedUrl,
}));

import {
  buildObjectContentDisposition,
  createPrivateObjectUpload,
  createPrivateObjectUrl,
  deletePrivateObjectIfUnreferenced,
  downloadPrivateObjectToFile,
  getObjectStorageProvider,
  isObjectStorageConfigured,
  readPortalBrandImage,
  readPrivateSeaweedFSBuffer,
  storePrivateObject,
  statPrivateObject,
} from "../lib/objectStorage";

const names = [
  "PORTAL_SAG_ENVIRONMENT",
  "SQL_DATABASE",
  "OBJECT_STORAGE_PROVIDER",
  "OBJECT_STORAGE_PREFIX",
  "OBJECT_STORAGE_SIGNED_URL_SECONDS",
  "SEAWEEDFS_ENDPOINT",
  "SEAWEEDFS_REGION",
  "SEAWEEDFS_BUCKET",
  "SEAWEEDFS_FORCE_PATH_STYLE",
  "SEAWEEDFS_ACCESS_KEY_ID",
  "SEAWEEDFS_SECRET_ACCESS_KEY",
  "AZURE_BLOB_STORAGE_ACCOUNT_URL",
  "AZURE_BLOB_STORAGE_CONTAINER",
  "PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL",
  "PUBLIC_DOWNLOADS_STORAGE_CONTAINER",
] as const;

const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));

afterEach(() => {
  awsMocks.clientConfigs.length = 0;
  awsMocks.send.mockReset();
  awsMocks.signedUrl.mockReset();
  awsMocks.addRelativeTo.mockReset();
  for (const name of names) {
    const value = original[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function clearConfig() {
  for (const name of names) delete process.env[name];
  process.env.PORTAL_SAG_ENVIRONMENT = "production";
}

function qaConfig(prefix?: string) {
  clearConfig();
  Object.assign(process.env, {
    PORTAL_SAG_ENVIRONMENT: "qa", SQL_DATABASE: "PortalSAGWeb-TEST",
    OBJECT_STORAGE_PROVIDER: "seaweedfs", SEAWEEDFS_ENDPOINT: "https://seaweedfs.example.invalid",
    SEAWEEDFS_BUCKET: "portal-sag-content", SEAWEEDFS_ACCESS_KEY_ID: "fixture", SEAWEEDFS_SECRET_ACCESS_KEY: "fixture",
    AZURE_BLOB_STORAGE_ACCOUNT_URL: "https://fixtureaccount.blob.core.windows.net",
    AZURE_BLOB_STORAGE_CONTAINER: "private-fixture",
  });
  if (prefix !== undefined) process.env.OBJECT_STORAGE_PREFIX = prefix;
}

describe("selectable private object storage configuration", () => {
  it.each([undefined, "PortalSAGWeb", "PortalSAGWeb-TEST2", "PortalSAGWeb-TEST//local", "PortalSAGWeb-TEST/../production"])(
    "fails closed on an absent or invalid QA prefix (%s)",
    (prefix) => {
      qaConfig(prefix);
      expect(() => isObjectStorageConfigured()).toThrow(/OBJECT_STORAGE_PREFIX/);
      expect(awsMocks.send).not.toHaveBeenCalled();
    },
  );

  it("does not default configured object storage to production when the environment is absent", () => {
    qaConfig("PortalSAGWeb-TEST/qa");
    delete process.env.PORTAL_SAG_ENVIRONMENT;
    expect(() => isObjectStorageConfigured()).toThrow(/PORTAL_SAG_ENVIRONMENT/);
  });

  it.each([
    { storageBucket: "portal-sag-content", storageObjectKey: "PortalSAGWeb/content/unsafe" },
    { storageBucket: "portal-sag-content", storageObjectKey: "PortalSAGWeb-TEST/qa-copy/content/unsafe" },
    { storageBucket: "portal-sag-content", storageObjectKey: "PortalSAGWeb-TEST/qa/../unsafe" },
    { storageBucket: "portal-sag-content", storageObjectKey: "PortalSAGWeb-TEST/qa/%2e%2e/unsafe" },
    { storageBucket: "unexpected-bucket", storageObjectKey: "PortalSAGWeb-TEST/qa/content/unsafe" },
  ])("rejects other QA prefixes, buckets and noncanonical paths before requesting or signing (%j)", async (location) => {
    qaConfig("PortalSAGWeb-TEST/qa");
    const locator = { storageProvider: "s3" as const, ...location };
    await expect(statPrivateObject(locator)).rejects.toThrow(/ubicación privada.*QA/);
    await expect(downloadPrivateObjectToFile(locator, "not-written", 100)).rejects.toThrow(/ubicación privada.*QA/);
    await expect(readPrivateSeaweedFSBuffer(locator, 3, "0".repeat(64))).rejects.toThrow(/ubicación privada.*QA/);
    await expect(createPrivateObjectUrl({ ...locator, filename: "test.txt", mimeType: "text/plain" })).rejects.toThrow(/ubicación privada.*QA/);
    await expect(deletePrivateObjectIfUnreferenced(locator)).rejects.toThrow(/ubicación privada.*QA/);
    expect(awsMocks.send).not.toHaveBeenCalled();
    expect(awsMocks.signedUrl).not.toHaveBeenCalled();
  });

  it("allows only the selected QA provider and validates uploads before making a reservation", async () => {
    qaConfig("PortalSAGWeb-TEST/qa");
    await expect(statPrivateObject({ storageProvider: "azure_blob", storageContainer: "private-fixture", storageBlobName: "PortalSAGWeb-TEST/qa/content/file" }))
      .rejects.toThrow(/ubicación privada.*QA/);
    await expect(storePrivateObject({ bytes: Buffer.from("fixture"), sha256: "../../unsafe", extension: ".png", mimeType: "image/png" }))
      .rejects.toThrow(/ubicación privada.*QA/);
    expect(awsMocks.send).not.toHaveBeenCalled();
  });

  it("generates signed QA uploads and reads branding only inside the selected namespace", async () => {
    qaConfig("PortalSAGWeb-TEST/qa");
    awsMocks.signedUrl.mockResolvedValue("https://seaweedfs.example.invalid/mock");
    const upload = await createPrivateObjectUpload({ objectId: "guide-id-0001", extension: ".png", mimeType: "image/png", sizeBytes: 10 });
    expect(upload.locator).toMatchObject({ storageObjectKey: "PortalSAGWeb-TEST/qa/guides/uploads/guide-id-0001.png" });
    await createPrivateObjectUrl({ ...upload.locator, filename: "file.png", mimeType: "image/png" });
    expect(awsMocks.signedUrl.mock.calls[1][1].input.Key).toBe("PortalSAGWeb-TEST/qa/guides/uploads/guide-id-0001.png");
    awsMocks.send.mockResolvedValue({});
    await expect(readPortalBrandImage("login")).rejects.toThrow(/Invalid portal image metadata/);
    expect(awsMocks.send.mock.calls[0][0].input.Key).toBe("PortalSAGWeb-TEST/qa/Archivos/branding/sag-two-tone-icon.png");
  });
  it("buffers only expected SeaweedFS bytes and verifies the SHA-256 before returning", async () => {
    clearConfig();
    Object.assign(process.env, {
      OBJECT_STORAGE_PROVIDER: "seaweedfs", SEAWEEDFS_ENDPOINT: "https://seaweedfs.example.com",
      SEAWEEDFS_BUCKET: "portal-sag-content", SEAWEEDFS_ACCESS_KEY_ID: "fixture", SEAWEEDFS_SECRET_ACCESS_KEY: "fixture",
    });
    const locator = { storageProvider: "s3" as const, storageBucket: "portal-sag-content", storageObjectKey: "content/abc", storageObjectEtag: "expected" };
    const bytes = Buffer.from("test bytes");
    const sha = createHash("sha256").update(bytes).digest("hex");
    awsMocks.send.mockResolvedValueOnce({ ContentLength: bytes.length, Body: Readable.from([bytes]) });
    await expect(readPrivateSeaweedFSBuffer(locator, bytes.length, sha)).resolves.toEqual(bytes);
    expect(awsMocks.send.mock.calls[0][0].input).toMatchObject({ IfMatch: '"expected"', Key: "content/abc" });
    awsMocks.send.mockResolvedValueOnce({ ContentLength: bytes.length, Body: Readable.from([bytes, bytes]) });
    await expect(readPrivateSeaweedFSBuffer(locator, bytes.length, sha)).rejects.toThrow("Tamaño");
    awsMocks.send.mockResolvedValueOnce({ ContentLength: bytes.length, Body: Readable.from([bytes]) });
    await expect(readPrivateSeaweedFSBuffer(locator, bytes.length, "a".repeat(64))).rejects.toThrow("no coincide");
  });
  it("reports an entirely absent configuration without contacting a provider", () => {
    clearConfig();
    expect(isObjectStorageConfigured()).toBe(false);
  });

  it("requires a root HTTPS endpoint", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "seaweedfs";
    process.env.SEAWEEDFS_ENDPOINT = "http://seaweedfs.internal:8333/path";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "secret";
    expect(() => isObjectStorageConfigured()).toThrow(/HTTPS raíz/);
  });

  it("accepts SeaweedFS S3 gateway settings without exposing credentials", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "seaweedfs";
    process.env.SEAWEEDFS_ENDPOINT = "https://seaweedfs.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "secret";
    process.env.SEAWEEDFS_FORCE_PATH_STYLE = "true";
    expect(isObjectStorageConfigured()).toBe(true);
    expect(getObjectStorageProvider()).toBe("seaweedfs");
  });

  it("rejects the retired s3 write-provider value", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "s3";
    process.env.SEAWEEDFS_ENDPOINT = "https://seaweedfs.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "secret";
    expect(() => isObjectStorageConfigured()).toThrow(/seaweedfs o azure_blob/);
  });

  it("requires the write provider switch when provider settings exist", () => {
    clearConfig();
    process.env.SEAWEEDFS_ENDPOINT = "https://seaweedfs.example.com";
    expect(() => isObjectStorageConfigured()).toThrow(/OBJECT_STORAGE_PROVIDER/);
  });

  it("selects Azure Blob with managed identity while retaining optional SeaweedFS settings", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "azure_blob";
    process.env.AZURE_BLOB_STORAGE_ACCOUNT_URL = "https://portalsagcontent.blob.core.windows.net";
    process.env.AZURE_BLOB_STORAGE_CONTAINER = "portal-sag-content";
    process.env.SEAWEEDFS_ENDPOINT = "https://seaweedfs.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "secret";
    expect(isObjectStorageConfigured()).toBe(true);
    expect(getObjectStorageProvider()).toBe("azure_blob");
  });

  it("rejects a non-Azure HTTPS endpoint in Azure Blob mode", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "azure_blob";
    process.env.AZURE_BLOB_STORAGE_ACCOUNT_URL = "https://storage.example.com";
    process.env.AZURE_BLOB_STORAGE_CONTAINER = "portal-sag-content";
    expect(() => isObjectStorageConfigured()).toThrow(/Azure Blob Storage/);
  });

  it("accepts the previous Azure Blob setting names during a controlled upgrade", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "azure_blob";
    process.env.PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL = "https://portalsagcontent.blob.core.windows.net";
    process.env.PUBLIC_DOWNLOADS_STORAGE_CONTAINER = "portal-sag-content";
    expect(isObjectStorageConfigured()).toBe(true);
  });

  it("fails closed when new and legacy Azure settings disagree", () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "azure_blob";
    process.env.AZURE_BLOB_STORAGE_ACCOUNT_URL = "https://portalsagcontent.blob.core.windows.net";
    process.env.PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL = "https://otheraccount.blob.core.windows.net";
    process.env.AZURE_BLOB_STORAGE_CONTAINER = "portal-sag-content";
    expect(() => isObjectStorageConfigured()).toThrow(/no pueden tener valores diferentes/);
  });

  it("selects SeaweedFS for new writes while preserving the s3 locator contract", async () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "seaweedfs";
    process.env.SEAWEEDFS_ENDPOINT = "https://seaweedfs.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "do-not-expose-this-secret";
    awsMocks.signedUrl.mockResolvedValue("https://seaweedfs.example.com/signed-upload");

    const upload = await createPrivateObjectUpload({
      objectId: "guide_upload_1234",
      extension: ".mp4",
      mimeType: "video/mp4",
      sizeBytes: 1024,
    });

    expect(upload.locator).toMatchObject({
      storageProvider: "s3",
      storageBucket: "portal-sag-content",
    });
    expect(upload.url).not.toContain("do-not-expose-this-secret");
    expect(awsMocks.clientConfigs[0]).toMatchObject({
      endpoint: "https://seaweedfs.example.com",
      forcePathStyle: true,
    });
  });

  it("signs storcube without the port but preserves the port on the client-facing URL", async () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "seaweedfs";
    process.env.SEAWEEDFS_ENDPOINT = "https://storcube.sagweb.co:8333";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "fixture-access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "fixture-secret";
    awsMocks.signedUrl.mockResolvedValue("https://storcube.sagweb.co/a%20b?fixture=a%2Bb");

    const upload = () => createPrivateObjectUpload({
      objectId: "guide_upload_1234",
      extension: ".mp4",
      mimeType: "video/mp4",
      sizeBytes: 1024,
    });
    expect((await upload()).url).toBe("https://storcube.sagweb.co:8333/a%20b?fixture=a%2Bb");
    expect(awsMocks.clientConfigs.map((config) => config.endpoint)).toEqual([
      "https://storcube.sagweb.co:8333", "https://storcube.sagweb.co",
    ]);
    expect(awsMocks.addRelativeTo).toHaveBeenCalledWith(expect.any(Function), {
      name: "storcubeCanonicalHost", relation: "before", toMiddleware: "httpSigningMiddleware",
    });
    awsMocks.signedUrl.mockResolvedValue("https://unrelated.example.com/");
    await expect(upload()).rejects.toThrow(/origen/);
  });

  it("rebuilds the client when the secret changes but the access key does not", async () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "seaweedfs";
    process.env.SEAWEEDFS_ENDPOINT = "https://rotation.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "fixture-access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "first-fixture-secret";
    const locator = {
      storageProvider: "s3" as const, storageBucket: "portal-sag-content", storageObjectKey: "fixture",
    };
    awsMocks.send.mockResolvedValue({ ContentLength: 512 });
    await statPrivateObject(locator);
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "second-fixture-secret";
    await statPrivateObject(locator);
    expect(awsMocks.clientConfigs).toHaveLength(2);
    expect(awsMocks.clientConfigs[1].credentials).toEqual({
      accessKeyId: "fixture-access", secretAccessKey: "second-fixture-secret",
    });
  });

  it("reads historical s3 locators through the configured SeaweedFS gateway", async () => {
    clearConfig();
    process.env.OBJECT_STORAGE_PROVIDER = "azure_blob";
    process.env.AZURE_BLOB_STORAGE_ACCOUNT_URL = "https://portalsagcontent.blob.core.windows.net";
    process.env.AZURE_BLOB_STORAGE_CONTAINER = "portal-sag-content";
    process.env.SEAWEEDFS_ENDPOINT = "https://legacy-seaweedfs.example.com";
    process.env.SEAWEEDFS_BUCKET = "portal-sag-content";
    process.env.SEAWEEDFS_ACCESS_KEY_ID = "access";
    process.env.SEAWEEDFS_SECRET_ACCESS_KEY = "secret";
    awsMocks.send.mockResolvedValue({
      ContentLength: 512,
      ContentType: "application/pdf",
      ETag: "\"legacy-etag\"",
    });

    await expect(statPrivateObject({
      storageProvider: "s3",
      storageBucket: "portal-sag-content",
      storageObjectKey: "legacy/document.pdf",
    })).resolves.toEqual({
      byteCount: 512,
      mimeType: "application/pdf",
      etag: "legacy-etag",
    });
    expect(awsMocks.clientConfigs[0]).toMatchObject({
      endpoint: "https://legacy-seaweedfs.example.com",
    });
  });

  it("does not require unsupported conditional PutObject behavior from SeaweedFS", () => {
    const source = readFileSync(
      new URL("../lib/objectStorage.ts", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("async function storeSeaweedFSObject");
    const end = source.indexOf("async function storeAzureBlob", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).not.toContain("IfNoneMatch");
    expect(source.slice(start, end)).toContain("HeadObjectCommand");
    expect(source.slice(start, end)).toContain("Metadata?.sha256");
  });

  it("keeps forced downloads and inline public files as distinct response contracts", () => {
    expect(buildObjectContentDisposition("attachment", "video demo.mp4"))
      .toBe("attachment; filename*=UTF-8''video%20demo.mp4");
    expect(buildObjectContentDisposition("inline", "video demo.mp4"))
      .toBe("inline; filename*=UTF-8''video%20demo.mp4");
  });
});
