import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DefaultAzureCredential } from "@azure/identity";
import {
  BlobSASPermissions,
  BlobServiceClient,
  generateBlobSASQueryParameters,
  type UserDelegationKey,
} from "@azure/storage-blob";
import { createWriteStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import sql from "mssql";
import { configuredPortalEnvironment } from "./portalEnvironment";
import { configuredPortalDatabase, getSqlPool } from "./sql";
import { runSqlTransaction } from "./sqlTransaction";

export type ObjectStorageProvider = "s3" | "azure_blob";
export type ObjectStorageWriteProvider = "seaweedfs" | "azure_blob";

export type PrivateObjectLocator =
  | {
      storageProvider: "s3";
      storageBucket: string;
      storageObjectKey: string;
      storageObjectEtag?: string;
    }
  | {
      storageProvider: "azure_blob";
      storageContainer: string;
      storageBlobName: string;
      storageBlobEtag?: string;
    };

export type StoredPrivateObject = PrivateObjectLocator & {
  storageSha256: string;
};

type RegistrationReservation = {
  token: string;
  expiresAt: number;
};

const registrationReservations = new Map<string, RegistrationReservation>();

function locatorKey(input: PrivateObjectLocator): string {
  return input.storageProvider === "s3"
    ? `s3\0${input.storageBucket}\0${input.storageObjectKey}`
    : `azure_blob\0${input.storageContainer}\0${input.storageBlobName}`;
}

export function getPrivateObjectRegistrationToken(
  input: PrivateObjectLocator,
): string | undefined {
  const key = locatorKey(input);
  const reservation = registrationReservations.get(key);
  if (!reservation) return undefined;
  if (reservation.expiresAt <= Date.now()) {
    registrationReservations.delete(key);
    return undefined;
  }
  return reservation.token;
}

export type PrivateObjectUpload = {
  locator: PrivateObjectLocator;
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
};

export type PrivateObjectStat = {
  byteCount: number;
  mimeType: string | null;
  etag?: string;
};

function quotedEtag(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.replace(/^"|"$/g, "");
  return normalized ? `"${normalized}"` : undefined;
}

type SharedConfig = {
  prefix: string;
  signedUrlSeconds: number;
};

type SeaweedFSConfig = SharedConfig & {
  provider: "seaweedfs";
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
};

type AzureBlobConfig = SharedConfig & {
  provider: "azure_blob";
  accountName: string;
  accountUrl: string;
  containerName: string;
};

const SEAWEEDFS_SETTING_NAMES = [
  "SEAWEEDFS_ENDPOINT",
  "SEAWEEDFS_REGION",
  "SEAWEEDFS_BUCKET",
  "SEAWEEDFS_FORCE_PATH_STYLE",
  "SEAWEEDFS_ACCESS_KEY_ID",
  "SEAWEEDFS_SECRET_ACCESS_KEY",
] as const;

const AZURE_SETTING_NAMES = [
  "AZURE_BLOB_STORAGE_ACCOUNT_URL",
  "AZURE_BLOB_STORAGE_CONTAINER",
  "PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL",
  "PUBLIC_DOWNLOADS_STORAGE_CONTAINER",
] as const;

let cachedSeaweedFSClient: { signature: string; client: S3Client; presigner: S3Client } | null = null;
let cachedAzureService: { accountUrl: string; client: BlobServiceClient } | null = null;
let cachedDelegation: { accountUrl: string; key: UserDelegationKey; expiresAt: Date } | null = null;

function configured(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function required(name: string): string {
  const value = configured(name);
  if (!value) throw new Error(`${name} no está configurado.`);
  return value;
}

function hasAny(names: readonly string[]): boolean {
  return names.some((name) => configured(name) !== undefined);
}

function azureSetting(primaryName: string, legacyName: string): string | undefined {
  const primary = configured(primaryName);
  const legacy = configured(legacyName);
  if (primary && legacy && primary !== legacy) {
    throw new Error(`${primaryName} y ${legacyName} no pueden tener valores diferentes.`);
  }
  return primary ?? legacy;
}

function parseBoolean(name: string, fallback: boolean): boolean {
  const value = configured(name)?.toLowerCase();
  if (!value) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} debe ser true o false.`);
}

function readSharedConfig(): SharedConfig {
  const environment = configuredPortalEnvironment();
  const explicitPrefix = configured("OBJECT_STORAGE_PREFIX");
  const prefix = (explicitPrefix || "portal-sag/runtime")
    .replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix.includes("..") || !/^[a-zA-Z0-9/_-]+$/.test(prefix)) {
    throw new Error("OBJECT_STORAGE_PREFIX no es válido.");
  }
  if (environment === "qa" &&
      (!explicitPrefix || !/^PortalSAGWeb-TEST(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix))) {
    throw new Error("OBJECT_STORAGE_PREFIX en QA debe ser PortalSAGWeb-TEST o un subdirectorio de ese prefijo.");
  }

  const signedUrlSeconds = Number(configured("OBJECT_STORAGE_SIGNED_URL_SECONDS") || "300");
  if (!Number.isInteger(signedUrlSeconds) || signedUrlSeconds < 60 || signedUrlSeconds > 900) {
    throw new Error("OBJECT_STORAGE_SIGNED_URL_SECONDS debe estar entre 60 y 900.");
  }
  return { prefix, signedUrlSeconds };
}

function readWriteProvider(): ObjectStorageWriteProvider | null {
  const raw = configured("OBJECT_STORAGE_PROVIDER")?.toLowerCase();
  if (!raw) {
    if (
      hasAny(SEAWEEDFS_SETTING_NAMES) ||
      hasAny(AZURE_SETTING_NAMES) ||
      configured("OBJECT_STORAGE_PREFIX") ||
      configured("OBJECT_STORAGE_SIGNED_URL_SECONDS")
    ) {
      throw new Error("OBJECT_STORAGE_PROVIDER debe seleccionar explícitamente seaweedfs o azure_blob.");
    }
    return null;
  }
  if (raw !== "seaweedfs" && raw !== "azure_blob") {
    throw new Error("OBJECT_STORAGE_PROVIDER debe ser seaweedfs o azure_blob.");
  }
  return raw;
}

function readSeaweedFSConfig(requiredForOperation = false): SeaweedFSConfig | null {
  if (!hasAny(SEAWEEDFS_SETTING_NAMES)) {
    if (requiredForOperation) {
      throw Object.assign(new Error("SeaweedFS no está configurado."), { status: 503 });
    }
    return null;
  }

  let endpointUrl: URL;
  try {
    endpointUrl = new URL(required("SEAWEEDFS_ENDPOINT"));
  } catch {
    throw new Error("SEAWEEDFS_ENDPOINT debe ser un endpoint HTTPS raíz válido.");
  }
  if (
    endpointUrl.protocol !== "https:" ||
    endpointUrl.username ||
    endpointUrl.password ||
    endpointUrl.search ||
    endpointUrl.hash ||
    !["", "/"].includes(endpointUrl.pathname)
  ) {
    throw new Error("SEAWEEDFS_ENDPOINT debe ser un endpoint HTTPS raíz sin credenciales, ruta ni query string.");
  }
  const bucket = required("SEAWEEDFS_BUCKET");
  if (!/^(?!.*\.\.)(?!-)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("SEAWEEDFS_BUCKET no es un nombre de bucket S3 válido.");
  }

  return {
    provider: "seaweedfs",
    ...readSharedConfig(),
    endpoint: endpointUrl.origin,
    region: configured("SEAWEEDFS_REGION") || "us-east-1",
    bucket,
    accessKeyId: required("SEAWEEDFS_ACCESS_KEY_ID"),
    secretAccessKey: required("SEAWEEDFS_SECRET_ACCESS_KEY"),
    forcePathStyle: parseBoolean("SEAWEEDFS_FORCE_PATH_STYLE", true),
  };
}

function readAzureBlobConfig(requiredForOperation = false): AzureBlobConfig | null {
  if (!hasAny(AZURE_SETTING_NAMES)) {
    if (requiredForOperation) {
      throw Object.assign(new Error("Azure Blob Storage no está configurado."), { status: 503 });
    }
    return null;
  }

  const accountUrlValue = azureSetting(
    "AZURE_BLOB_STORAGE_ACCOUNT_URL",
    "PUBLIC_DOWNLOADS_STORAGE_ACCOUNT_URL",
  );
  if (!accountUrlValue) throw new Error("AZURE_BLOB_STORAGE_ACCOUNT_URL no está configurado.");
  const accountUrl = accountUrlValue.replace(/\/+$/, "");
  const match = /^https:\/\/([a-z0-9]{3,24})\.blob\.core\.windows\.net$/i.exec(accountUrl);
  if (!match) {
    throw new Error("AZURE_BLOB_STORAGE_ACCOUNT_URL debe ser un endpoint HTTPS válido de Azure Blob Storage.");
  }
  const containerName = azureSetting(
    "AZURE_BLOB_STORAGE_CONTAINER",
    "PUBLIC_DOWNLOADS_STORAGE_CONTAINER",
  );
  if (!containerName) throw new Error("AZURE_BLOB_STORAGE_CONTAINER no está configurado.");
  if (!/^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(containerName)) {
    throw new Error("AZURE_BLOB_STORAGE_CONTAINER no es un nombre de container válido.");
  }

  return {
    provider: "azure_blob",
    ...readSharedConfig(),
    accountName: match[1].toLowerCase(),
    accountUrl,
    containerName,
  };
}

function getWriteConfig(): SeaweedFSConfig | AzureBlobConfig | null {
  const provider = readWriteProvider();
  if (!provider) return null;
  return provider === "seaweedfs"
    ? readSeaweedFSConfig(true)
    : readAzureBlobConfig(true);
}

// In production the persisted provider still selects historical objects. In QA
// a copied locator is not authority to access another provider, bucket or prefix.
function assertQaObjectLocator(locator: PrivateObjectLocator): void {
  if (configuredPortalEnvironment() !== "qa") return;
  const config = getWriteConfig();
  const name = locator.storageProvider === "s3" ? locator.storageObjectKey : locator.storageBlobName;
  const destinationMatches = locator.storageProvider === "s3"
    ? config?.provider === "seaweedfs" && locator.storageBucket === config.bucket
    : config?.provider === "azure_blob" && locator.storageContainer === config.containerName;
  if (!config || !destinationMatches || !name.startsWith(`${config.prefix}/`) ||
      !/^[a-zA-Z0-9_.\/-]+$/.test(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")) {
    throw Object.assign(new Error("La ubicación privada del objeto no pertenece al almacenamiento QA configurado."), { status: 409 });
  }
}

function getSeaweedFSClients(config: SeaweedFSConfig) {
  const signature = createHash("sha256").update(JSON.stringify([
    config.endpoint,
    config.region,
    config.accessKeyId,
    config.secretAccessKey,
    config.forcePathStyle ? "path" : "virtual",
  ])).digest("hex");
  if (!cachedSeaweedFSClient || cachedSeaweedFSClient.signature !== signature) {
    if (cachedSeaweedFSClient) {
      cachedSeaweedFSClient.client.destroy();
      if (cachedSeaweedFSClient.presigner !== cachedSeaweedFSClient.client) cachedSeaweedFSClient.presigner.destroy();
    }
    const options = {
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    };
    const isStorcubeProxy = config.endpoint === "https://storcube.sagweb.co:8333" && config.forcePathStyle;
    const checksums = isStorcubeProxy
      ? { requestChecksumCalculation: "WHEN_REQUIRED" as const, responseChecksumValidation: "WHEN_REQUIRED" as const }
      : {};
    const client = new S3Client({ ...options, ...checksums, endpoint: config.endpoint });
    let presigner = client;
    if (isStorcubeProxy) {
      // This gateway's reverse proxy strips the port from Host before S3 verifies signatures.
      type Middleware = Parameters<typeof client.middlewareStack.addRelativeTo>[0];
      const canonicalHost = ((next: (args: unknown) => Promise<unknown>) => async (args: unknown) => {
        const request = (args as { request?: { hostname?: string; headers?: Record<string, string> } }).request;
        if (request?.hostname === "storcube.sagweb.co" && request.headers) request.headers.host = request.hostname;
        return next(args);
      }) as Middleware;
      client.middlewareStack.addRelativeTo(
        canonicalHost,
        { name: "storcubeCanonicalHost", relation: "before", toMiddleware: "httpSigningMiddleware" },
      );
      presigner = new S3Client({ ...options, ...checksums, endpoint: "https://storcube.sagweb.co" });
    }
    cachedSeaweedFSClient = {
      signature,
      client,
      presigner,
    };
  }
  return cachedSeaweedFSClient;
}

function getSeaweedFSClient(config: SeaweedFSConfig): S3Client {
  return getSeaweedFSClients(config).client;
}

async function signSeaweedFSUrl(config: SeaweedFSConfig, command: GetObjectCommand | PutObjectCommand): Promise<string> {
  const { client, presigner } = getSeaweedFSClients(config);
  const signed = await getSignedUrl(presigner, command, { expiresIn: config.signedUrlSeconds });
  if (presigner === client) return signed;
  const url = new URL(signed);
  if (url.origin !== "https://storcube.sagweb.co") throw new Error("El origen de la URL firmada no coincide con storcube.");
  url.port = "8333";
  return url.toString();
}

function getAzureService(config: AzureBlobConfig): BlobServiceClient {
  if (!cachedAzureService || cachedAzureService.accountUrl !== config.accountUrl) {
    cachedAzureService = {
      accountUrl: config.accountUrl,
      client: new BlobServiceClient(config.accountUrl, new DefaultAzureCredential()),
    };
    cachedDelegation = null;
  }
  return cachedAzureService.client;
}

function isAzureConflict(error: unknown): boolean {
  return (error as { statusCode?: number }).statusCode === 409;
}

export function isObjectStorageConfigured(): boolean {
  return getWriteConfig() !== null;
}

export function getObjectStorageProvider(): ObjectStorageWriteProvider | null {
  return readWriteProvider();
}

function validateGuideUploadInput(input: {
  objectId: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
}): void {
  if (!/^[a-zA-Z0-9_-]{8,150}$/.test(input.objectId)) {
    throw Object.assign(new Error("El identificador de carga no es válido."), { status: 400 });
  }
  if (!/^\.[a-z0-9]{2,8}$/.test(input.extension)) {
    throw Object.assign(new Error("La extensión de carga no es válida."), { status: 400 });
  }
  if (!/^[a-z0-9][a-z0-9.+-]+\/[a-z0-9][a-z0-9.+-]+$/i.test(input.mimeType)) {
    throw Object.assign(new Error("El tipo de contenido de carga no es válido."), { status: 400 });
  }
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    throw Object.assign(new Error("El tamaño declarado de carga no es válido."), { status: 400 });
  }
}

export async function createPrivateObjectUpload(input: {
  objectId: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
}): Promise<PrivateObjectUpload> {
  validateGuideUploadInput(input);
  const config = getWriteConfig();
  if (!config) {
    throw Object.assign(new Error("El almacenamiento privado de archivos aún no está configurado."), { status: 503 });
  }
  const objectName = `${config.prefix}/guides/uploads/${input.objectId}${input.extension}`;
  const expiresAt = new Date(Date.now() + config.signedUrlSeconds * 1000);
  if (config.provider === "seaweedfs") {
    const command = new PutObjectCommand({
      Bucket: config.bucket,
      Key: objectName,
      ContentType: input.mimeType,
      ContentLength: input.sizeBytes,
      Metadata: { "declared-size": String(input.sizeBytes) },
    });
    return {
      locator: {
        storageProvider: "s3",
        storageBucket: config.bucket,
        storageObjectKey: objectName,
      },
      url: await signSeaweedFSUrl(config, command),
      method: "PUT",
      headers: {
        "Content-Type": input.mimeType,
        "x-amz-meta-declared-size": String(input.sizeBytes),
      },
      expiresAt: expiresAt.toISOString(),
    };
  }

  const sas = generateBlobSASQueryParameters({
    containerName: config.containerName,
    blobName: objectName,
    permissions: BlobSASPermissions.parse("cw"),
    startsOn: new Date(Date.now() - 60_000),
    expiresOn: expiresAt,
  }, await getDelegationKey(config), config.accountName).toString();
  const blobUrl = getAzureService(config)
    .getContainerClient(config.containerName)
    .getBlockBlobClient(objectName)
    .url;
  return {
    locator: {
      storageProvider: "azure_blob",
      storageContainer: config.containerName,
      storageBlobName: objectName,
    },
    url: `${blobUrl}?${sas}`,
    method: "PUT",
    headers: {
      "Content-Type": input.mimeType,
      "x-ms-blob-type": "BlockBlob",
      "x-ms-meta-declaredsize": String(input.sizeBytes),
    },
    expiresAt: expiresAt.toISOString(),
  };
}

async function storeSeaweedFSObject(
  config: SeaweedFSConfig,
  input: { bytes: Buffer; sha256: string; extension: string; mimeType: string },
): Promise<StoredPrivateObject> {
  const client = getSeaweedFSClient(config);
  const objectKey = `${config.prefix}/content/${input.sha256}${input.extension}`;
  await client.send(new PutObjectCommand({
    Bucket: config.bucket,
    Key: objectKey,
    Body: input.bytes,
    ContentLength: input.bytes.length,
    ContentType: input.mimeType,
    Metadata: { sha256: input.sha256 },
  }));

  const properties = await client.send(new HeadObjectCommand({
    Bucket: config.bucket,
    Key: objectKey,
  }));
  if (
    Number(properties.ContentLength ?? -1) !== input.bytes.length ||
    properties.Metadata?.sha256?.toLowerCase() !== input.sha256.toLowerCase()
  ) {
    throw new Error("La verificación remota del objeto no coincide con tamaño y SHA-256 esperados.");
  }
  return {
    storageProvider: "s3",
    storageBucket: config.bucket,
    storageObjectKey: objectKey,
    storageObjectEtag: properties.ETag?.replace(/^"|"$/g, ""),
    storageSha256: input.sha256,
  };
}

async function storeAzureBlob(
  config: AzureBlobConfig,
  input: { bytes: Buffer; sha256: string; extension: string; mimeType: string },
): Promise<StoredPrivateObject> {
  const container = getAzureService(config).getContainerClient(config.containerName);
  const blobName = `${config.prefix}/content/${input.sha256}${input.extension}`;
  const blob = container.getBlockBlobClient(blobName);
  try {
    await blob.uploadData(input.bytes, {
      conditions: { ifNoneMatch: "*" },
      blobHTTPHeaders: { blobContentType: input.mimeType },
      metadata: { sha256: input.sha256 },
    });
  } catch (error) {
    if (!isAzureConflict(error)) throw error;
  }

  const properties = await blob.getProperties();
  if (
    Number(properties.contentLength ?? -1) !== input.bytes.length ||
    properties.metadata?.sha256?.toLowerCase() !== input.sha256.toLowerCase()
  ) {
    throw new Error("La verificación remota del blob no coincide con tamaño y SHA-256 esperados.");
  }
  return {
    storageProvider: "azure_blob",
    storageContainer: config.containerName,
    storageBlobName: blobName,
    storageBlobEtag: properties.etag,
    storageSha256: input.sha256,
  };
}

export async function storePrivateObject(input: {
  bytes: Buffer;
  sha256: string;
  extension: string;
  mimeType: string;
  requiredProvider?: ObjectStorageWriteProvider;
}): Promise<StoredPrivateObject> {
  const config = getWriteConfig();
  if (!config || (input.requiredProvider && config.provider !== input.requiredProvider)) {
    throw Object.assign(new Error("El almacenamiento privado de archivos aún no está configurado."), { status: 503 });
  }
  const locator: PrivateObjectLocator = config.provider === "seaweedfs"
    ? {
        storageProvider: "s3",
        storageBucket: config.bucket,
        storageObjectKey: `${config.prefix}/content/${input.sha256}${input.extension}`,
      }
    : {
        storageProvider: "azure_blob",
        storageContainer: config.containerName,
        storageBlobName: `${config.prefix}/content/${input.sha256}${input.extension}`,
      };
  assertQaObjectLocator(locator);
  const registrationToken = await tryReserveObjectRegistration(locator);
  try {
    const stored = config.provider === "seaweedfs"
      ? await storeSeaweedFSObject(config, input)
      : await storeAzureBlob(config, input);
    if (registrationToken) {
      registrationReservations.set(locatorKey(stored), {
        token: registrationToken,
        expiresAt: Date.now() + 30 * 60_000,
      });
    }
    return stored;
  } catch (error) {
    if (registrationToken) await releaseObjectDeletionClaim(locator, registrationToken);
    throw error;
  }
}

/** Bounded same-origin delivery for authenticated private SeaweedFS media.
 * Do not use for unbounded or anonymous downloads. No URLs leave this boundary. */
export async function readPrivateSeaweedFSBuffer(
  input: Extract<PrivateObjectLocator, { storageProvider: "s3" }>,
  expectedBytes: number,
  expectedSha256: string,
): Promise<Buffer> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 30_000_000 ||
      !/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error("Metadatos de archivo privado no válidos.");
  assertQaObjectLocator(input);
  const config = readSeaweedFSConfig(true)!;
  if (config.bucket !== input.storageBucket) throw new Error("Ubicación de archivo privado no válida.");
  const response = await getSeaweedFSClient(config).send(new GetObjectCommand({
    Bucket: input.storageBucket, Key: input.storageObjectKey, IfMatch: quotedEtag(input.storageObjectEtag),
  }), { abortSignal: AbortSignal.timeout(20_000) });
  if (!response.Body) throw new Error("Archivo privado vacío.");
  const responseBody = response.Body as Readable;
  const stream = Readable.from(responseBody as AsyncIterable<Uint8Array>);
  const output = Buffer.allocUnsafe(expectedBytes);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    if (response.ContentLength !== expectedBytes) throw new Error("Tamaño de archivo privado inesperado.");
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      if (bytes + chunk.length > expectedBytes) throw new Error("Tamaño de archivo privado inesperado.");
      chunk.copy(output, bytes);
      bytes += chunk.length;
      hash.update(chunk);
    }
    if (bytes !== expectedBytes || hash.digest("hex") !== expectedSha256) throw new Error("Archivo privado no coincide con los metadatos verificados.");
    return output;
  } finally {
    stream.destroy();
    responseBody.destroy?.();
  }
}

export async function statPrivateObject(input: PrivateObjectLocator): Promise<PrivateObjectStat> {
  assertQaObjectLocator(input);
  if (input.storageProvider === "s3") {
    const config = readSeaweedFSConfig(true)!;
    if (config.bucket !== input.storageBucket) {
      throw new Error("La ubicación privada del objeto no coincide con la configuración SeaweedFS activa.");
    }
    const properties = await getSeaweedFSClient(config).send(new HeadObjectCommand({
      Bucket: input.storageBucket,
      Key: input.storageObjectKey,
    }));
    return {
      byteCount: Number(properties.ContentLength ?? -1),
      mimeType: properties.ContentType ?? null,
      etag: properties.ETag?.replace(/^"|"$/g, ""),
    };
  }
  const config = readAzureBlobConfig(true)!;
  if (config.containerName !== input.storageContainer) {
    throw new Error("La ubicación privada del blob no coincide con la configuración Azure activa.");
  }
  const properties = await getAzureService(config)
    .getContainerClient(input.storageContainer)
    .getBlobClient(input.storageBlobName)
    .getProperties();
  return {
    byteCount: Number(properties.contentLength ?? -1),
    mimeType: properties.contentType ?? null,
    etag: properties.etag,
  };
}

export async function downloadPrivateObjectToFile(
  input: PrivateObjectLocator,
  destinationPath: string,
  maximumBytes: number,
): Promise<PrivateObjectStat> {
  const properties = await statPrivateObject(input);
  if (properties.byteCount < 0 || properties.byteCount > maximumBytes) {
    throw Object.assign(new Error("El objeto privado supera el límite permitido."), { status: 413 });
  }
  assertQaObjectLocator(input);
  if (input.storageProvider === "s3") {
    const config = readSeaweedFSConfig(true)!;
    const response = await getSeaweedFSClient(config).send(new GetObjectCommand({
      Bucket: input.storageBucket,
      Key: input.storageObjectKey,
      IfMatch: quotedEtag(input.storageObjectEtag),
    }));
    if (!response.Body) throw new Error("El objeto privado no tiene contenido.");
    await pipeline(Readable.from(response.Body as AsyncIterable<Uint8Array>), createWriteStream(destinationPath, { flags: "wx" }));
    return properties;
  }
  const config = readAzureBlobConfig(true)!;
  await getAzureService(config)
    .getContainerClient(input.storageContainer)
    .getBlobClient(input.storageBlobName)
    .downloadToFile(destinationPath, 0, undefined, {
      conditions: input.storageBlobEtag ? { ifMatch: input.storageBlobEtag } : undefined,
    });
  return properties;
}

async function tryClaimUnreferencedObject(input: PrivateObjectLocator): Promise<string | null> {
  const capability = await (await getSqlPool()).request().query<{ supported: boolean }>(`
    SELECT CONVERT(bit,CASE WHEN OBJECT_ID(N'content.object_deletion_claims',N'U') IS NOT NULL
      THEN 1 ELSE 0 END) AS supported;
  `);
  if (!capability.recordset[0]?.supported) return null;
  const claimedBy = `object-cleanup:${randomUUID()}`;
  return runSqlTransaction(async (transaction) => {
    const request = new sql.Request(transaction);
    request.input("provider", sql.VarChar(30), input.storageProvider);
    request.input("container", sql.NVarChar(100), input.storageProvider === "azure_blob" ? input.storageContainer : null);
    request.input("blobName", sql.NVarChar(1024), input.storageProvider === "azure_blob" ? input.storageBlobName : null);
    request.input("bucket", sql.NVarChar(255), input.storageProvider === "s3" ? input.storageBucket : null);
    request.input("objectKey", sql.NVarChar(1024), input.storageProvider === "s3" ? input.storageObjectKey : null);
    request.input("claimedBy", sql.NVarChar(150), claimedBy);
    const result = await request.query<{ claimed: boolean }>(`
      DELETE content.object_deletion_claims
      WHERE claimed_at<DATEADD(minute,-30,SYSUTCDATETIME())
        AND
        (
          (@provider='s3' AND storage_provider='s3'
            AND storage_bucket=@bucket AND object_key=@objectKey)
          OR
          (@provider='azure_blob' AND storage_provider='azure_blob'
            AND storage_container=@container AND blob_name=@blobName)
        );
      IF EXISTS
      (
        SELECT 1 FROM content.files WITH (UPDLOCK,HOLDLOCK)
        WHERE
          (@provider='s3' AND storage_provider='s3'
            AND storage_bucket=@bucket AND object_key=@objectKey)
          OR
          (@provider='azure_blob' AND storage_provider='azure_blob'
            AND storage_container=@container AND blob_name=@blobName)
      )
      BEGIN
        SELECT CONVERT(bit,0) AS claimed;
        RETURN;
      END;
      IF EXISTS
      (
        SELECT 1 FROM content.object_deletion_claims WITH (UPDLOCK,HOLDLOCK)
        WHERE
          (@provider='s3' AND storage_provider='s3'
            AND storage_bucket=@bucket AND object_key=@objectKey)
          OR
          (@provider='azure_blob' AND storage_provider='azure_blob'
            AND storage_container=@container AND blob_name=@blobName)
      )
      BEGIN
        SELECT CONVERT(bit,0) AS claimed;
        RETURN;
      END;
      INSERT content.object_deletion_claims
        (storage_provider,storage_container,blob_name,storage_bucket,object_key,claimed_by)
      VALUES(@provider,@container,@blobName,@bucket,@objectKey,@claimedBy);
      SELECT CONVERT(bit,1) AS claimed;
    `);
    return result.recordset[0]?.claimed ? claimedBy : null;
  });
}

async function tryReserveObjectRegistration(input: PrivateObjectLocator): Promise<string | null> {
  const capability = await (await getSqlPool()).request().query<{ supported: boolean }>(`
    SELECT CONVERT(bit,CASE WHEN OBJECT_ID(N'content.object_deletion_claims',N'U') IS NOT NULL
      THEN 1 ELSE 0 END) AS supported;
  `);
  if (!capability.recordset[0]?.supported) return null;
  const token = `object-registration:${randomUUID()}`;
  try {
    return await runSqlTransaction(async (transaction) => {
      const request = new sql.Request(transaction);
      request.input("provider", sql.VarChar(30), input.storageProvider);
      request.input("container", sql.NVarChar(100), input.storageProvider === "azure_blob" ? input.storageContainer : null);
      request.input("blobName", sql.NVarChar(1024), input.storageProvider === "azure_blob" ? input.storageBlobName : null);
      request.input("bucket", sql.NVarChar(255), input.storageProvider === "s3" ? input.storageBucket : null);
      request.input("objectKey", sql.NVarChar(1024), input.storageProvider === "s3" ? input.storageObjectKey : null);
      request.input("token", sql.NVarChar(150), token);
      const result = await request.query<{ reserved: boolean }>(`
        DELETE content.object_deletion_claims
        WHERE claimed_at<DATEADD(minute,-30,SYSUTCDATETIME())
          AND ((@provider='s3' AND storage_provider='s3'
              AND storage_bucket=@bucket AND object_key=@objectKey)
            OR (@provider='azure_blob' AND storage_provider='azure_blob'
              AND storage_container=@container AND blob_name=@blobName));
        IF EXISTS
        (
          SELECT 1 FROM content.files WITH (UPDLOCK,HOLDLOCK)
          WHERE (@provider='s3' AND storage_provider='s3'
              AND storage_bucket=@bucket AND object_key=@objectKey)
            OR (@provider='azure_blob' AND storage_provider='azure_blob'
              AND storage_container=@container AND blob_name=@blobName)
        )
        BEGIN
          SELECT CONVERT(bit,0) AS reserved;
          RETURN;
        END;
        IF EXISTS
        (
          SELECT 1 FROM content.object_deletion_claims WITH (UPDLOCK,HOLDLOCK)
          WHERE (@provider='s3' AND storage_provider='s3'
              AND storage_bucket=@bucket AND object_key=@objectKey)
            OR (@provider='azure_blob' AND storage_provider='azure_blob'
              AND storage_container=@container AND blob_name=@blobName)
        )
          THROW 51074,N'El objeto está reservado por otra operación.',1;
        INSERT content.object_deletion_claims
          (storage_provider,storage_container,blob_name,storage_bucket,object_key,claimed_by)
        VALUES(@provider,@container,@blobName,@bucket,@objectKey,@token);
        SELECT CONVERT(bit,1) AS reserved;
      `);
      return result.recordset[0]?.reserved ? token : null;
    });
  } catch (error) {
    const candidate = error as { number?: number; originalError?: { info?: { number?: number } } };
    if ((candidate.number ?? candidate.originalError?.info?.number) === 51074) {
      throw Object.assign(new Error("El archivo idéntico está siendo procesado por otra operación."), {
        status: 409,
        code: "object_registration_busy",
      });
    }
    throw error;
  }
}

async function releaseObjectDeletionClaim(input: PrivateObjectLocator, claimedBy: string): Promise<void> {
  const request = (await getSqlPool()).request();
  request.input("provider", sql.VarChar(30), input.storageProvider);
  request.input("container", sql.NVarChar(100), input.storageProvider === "azure_blob" ? input.storageContainer : null);
  request.input("blobName", sql.NVarChar(1024), input.storageProvider === "azure_blob" ? input.storageBlobName : null);
  request.input("bucket", sql.NVarChar(255), input.storageProvider === "s3" ? input.storageBucket : null);
  request.input("objectKey", sql.NVarChar(1024), input.storageProvider === "s3" ? input.storageObjectKey : null);
  request.input("claimedBy", sql.NVarChar(150), claimedBy);
  await request.query(`
    DELETE content.object_deletion_claims
    WHERE claimed_by=@claimedBy AND storage_provider=@provider
      AND ISNULL(storage_container,N'')=ISNULL(@container,N'')
      AND ISNULL(blob_name,N'')=ISNULL(@blobName,N'')
      AND ISNULL(storage_bucket,N'')=ISNULL(@bucket,N'')
      AND ISNULL(object_key,N'')=ISNULL(@objectKey,N'');
  `);
}

async function abandonObjectRegistration(input: PrivateObjectLocator): Promise<void> {
  const key = locatorKey(input);
  const reservation = registrationReservations.get(key);
  if (!reservation) return;
  registrationReservations.delete(key);
  await releaseObjectDeletionClaim(input, reservation.token);
}

function storageStatusCode(error: unknown): number | undefined {
  const candidate = error as { statusCode?: number; $metadata?: { httpStatusCode?: number } };
  return candidate.statusCode ?? candidate.$metadata?.httpStatusCode;
}

export async function deletePrivateObjectIfUnreferenced(input: PrivateObjectLocator): Promise<boolean> {
  assertQaObjectLocator(input);
  await abandonObjectRegistration(input);
  const claimedBy = await tryClaimUnreferencedObject(input);
  if (!claimedBy) return false;

  try {
    assertQaObjectLocator(input);
    if (input.storageProvider === "s3") {
      const config = readSeaweedFSConfig(true)!;
      if (config.bucket !== input.storageBucket) return false;
      const client = getSeaweedFSClient(config);
      try {
        await client.send(new HeadObjectCommand({
          Bucket: input.storageBucket,
          Key: input.storageObjectKey,
          IfMatch: quotedEtag(input.storageObjectEtag),
        }));
      } catch (error) {
        if (storageStatusCode(error) === 404) return true;
        if (storageStatusCode(error) === 412) return false;
        throw error;
      }
      try {
        await client.send(new DeleteObjectCommand({
          Bucket: input.storageBucket,
          Key: input.storageObjectKey,
          IfMatch: quotedEtag(input.storageObjectEtag),
        }));
        return true;
      } catch (error) {
        if (storageStatusCode(error) === 404) return true;
        if (storageStatusCode(error) === 412) return false;
        throw error;
      }
    }

    const config = readAzureBlobConfig(true)!;
    if (config.containerName !== input.storageContainer) return false;
    const blob = getAzureService(config)
      .getContainerClient(input.storageContainer)
      .getBlockBlobClient(input.storageBlobName);
    try {
      await blob.deleteIfExists({
        deleteSnapshots: "include",
        conditions: quotedEtag(input.storageBlobEtag)
          ? { ifMatch: quotedEtag(input.storageBlobEtag)! }
          : undefined,
      });
      return true;
    } catch (error) {
      if (storageStatusCode(error) === 404) return true;
      if (storageStatusCode(error) === 412) return false;
      throw error;
    }
  } finally {
    await releaseObjectDeletionClaim(input, claimedBy);
  }
}

async function getDelegationKey(config: AzureBlobConfig): Promise<UserDelegationKey> {
  const now = new Date();
  if (
    cachedDelegation &&
    cachedDelegation.accountUrl === config.accountUrl &&
    cachedDelegation.expiresAt.getTime() - now.getTime() > 5 * 60_000
  ) {
    return cachedDelegation.key;
  }
  const startsOn = new Date(now.getTime() - 5 * 60_000);
  const expiresAt = new Date(now.getTime() + 45 * 60_000);
  const key = await getAzureService(config).getUserDelegationKey(startsOn, expiresAt);
  cachedDelegation = { accountUrl: config.accountUrl, key, expiresAt };
  return key;
}

async function createAzureBlobUrl(
  config: AzureBlobConfig,
  input: Extract<PrivateObjectLocator, { storageProvider: "azure_blob" }> & {
    mimeType: string;
    filename: string;
    disposition?: "inline" | "attachment";
  },
): Promise<string> {
  if (config.containerName !== input.storageContainer) {
    throw new Error("La ubicación privada del blob no coincide con la configuración Azure activa.");
  }
  const now = new Date();
  const expiresOn = new Date(now.getTime() + config.signedUrlSeconds * 1000);
  const sas = generateBlobSASQueryParameters({
    containerName: input.storageContainer,
    blobName: input.storageBlobName,
    permissions: BlobSASPermissions.parse("r"),
    startsOn: new Date(now.getTime() - 60_000),
    expiresOn,
    contentType: input.mimeType,
    contentDisposition: buildObjectContentDisposition(input.disposition ?? "attachment", input.filename),
  }, await getDelegationKey(config), config.accountName).toString();
  const blobUrl = getAzureService(config)
    .getContainerClient(input.storageContainer)
    .getBlobClient(input.storageBlobName)
    .url;
  return `${blobUrl}?${sas}`;
}

export async function createPrivateObjectUrl(
  input: PrivateObjectLocator & {
    mimeType: string;
    filename: string;
    disposition?: "inline" | "attachment";
  },
): Promise<string> {
  assertQaObjectLocator(input);
  if (input.storageProvider === "s3") {
    const config = readSeaweedFSConfig(true)!;
    if (config.bucket !== input.storageBucket) {
      throw new Error("La ubicación privada del objeto no coincide con la configuración SeaweedFS activa.");
    }
    return signSeaweedFSUrl(
      config,
      new GetObjectCommand({
        Bucket: input.storageBucket,
        Key: input.storageObjectKey,
        ResponseContentType: input.mimeType,
        ResponseContentDisposition: buildObjectContentDisposition(input.disposition ?? "attachment", input.filename),
      }),
    );
  }
  return createAzureBlobUrl(readAzureBlobConfig(true)!, input);
}

const portalBrandImages = {
  login: { filename: "sag-two-tone-icon.png", size: 3581, sha256: "b04ea5e25b94ea73508101053f7d7aacb38bff0ec9adba3b41d32c9d537ebc5a" },
  sidebar: { filename: "sag-white-icon.png", size: 2901, sha256: "c172ae65f1ac2c2c1c1b0bb74baf0483650f5e80c2c7e5102af00adeb0f8f625" },
} as const;

export async function readPortalBrandImage(name: "login" | "sidebar"): Promise<Buffer> {
  const image = portalBrandImages[name];
  const config = readSeaweedFSConfig(true)!;
  const database = configuredPortalDatabase();
  const prefix = configuredPortalEnvironment() === "qa" ? config.prefix : database;
  const locator = {
    storageProvider: "s3" as const,
    storageBucket: config.bucket,
    storageObjectKey: `${prefix}/Archivos/branding/${image.filename}`,
  };
  assertQaObjectLocator(locator);
  const abortSignal = AbortSignal.timeout(4000);
  const result = await getSeaweedFSClient(config).send(new GetObjectCommand({
    Bucket: locator.storageBucket,
    Key: locator.storageObjectKey,
  }), { abortSignal });
  const stream = result.Body as Readable | undefined;
  if (!stream || result.ContentLength !== image.size || result.ContentType !== "image/png") {
    stream?.destroy?.();
    throw new Error("Invalid portal image metadata.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of stream) {
    abortSignal.throwIfAborted();
    const chunk = Buffer.from(part);
    bytes += chunk.length;
    if (bytes > image.size) throw new Error("Invalid portal image length.");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks, bytes);
  if (bytes !== image.size || createHash("sha256").update(body).digest("hex") !== image.sha256) {
    throw new Error("Invalid portal image integrity.");
  }
  return body;
}

export function buildObjectContentDisposition(
  disposition: "inline" | "attachment",
  filename: string,
): string {
  return `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** Checklists own UUID keys, not shared content-hash objects. Migration 085
 * stores their logical key, and the checklist adapter translates it into a
 * QA-only physical key. Never retry QA requests using the legacy physical key. */
function checklistObjectKey(locator: PrivateObjectLocator): string {
  const key = locator.storageProvider === "s3" ? locator.storageObjectKey : locator.storageBlobName;
  if (!/^checklists\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/payload\.(?:png|jpg|gif|webp|mp4|mov|webm|bin)$/.test(key)) {
    throw new Error("Invalid private checklist object key.");
  }
  return key;
}

function checklistPhysicalLocator(locator: PrivateObjectLocator): PrivateObjectLocator {
  const logicalKey = checklistObjectKey(locator);
  if (configuredPortalEnvironment() === "production") return locator;
  const key = `${readSharedConfig().prefix}/${logicalKey}`;
  const physical: PrivateObjectLocator = locator.storageProvider === "s3"
    ? { ...locator, storageObjectKey: key }
    : { ...locator, storageBlobName: key };
  assertQaObjectLocator(physical);
  return physical;
}

export function prepareChecklistPrivateObject(id: string, extension: string): PrivateObjectLocator {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || !/^\.(png|jpg|gif|webp|mp4|mov|webm|bin)$/.test(extension)) throw new Error("Invalid checklist upload identity.");
  const config = getWriteConfig();
  if (!config) throw Object.assign(new Error("El almacenamiento privado no está disponible."), { status: 503 });
  const key = `checklists/${id}/payload${extension}`;
  return config.provider === "seaweedfs" ? { storageProvider: "s3", storageBucket: config.bucket, storageObjectKey: key }
    : { storageProvider: "azure_blob", storageContainer: config.containerName, storageBlobName: key };
}
export async function storeChecklistPrivateObject(locator: PrivateObjectLocator, bytes: Buffer, sha256: string, mimeType: string): Promise<void> {
  locator = checklistPhysicalLocator(locator);
  const key = locator.storageProvider === "s3" ? locator.storageObjectKey : locator.storageBlobName;
  const config = getWriteConfig();
  if (!config || bytes.length < 1 || bytes.length > 100_000_000 || !/^[0-9a-f]{64}$/.test(sha256) || createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("Invalid checklist upload metadata.");
  if (locator.storageProvider === "s3") {
    if (config.provider !== "seaweedfs" || config.bucket !== locator.storageBucket) throw new Error("Checklist write provider changed.");
    const client = getSeaweedFSClient(config), abortSignal = AbortSignal.timeout(60_000);
    await client.send(new PutObjectCommand({ Bucket: locator.storageBucket, Key: key, Body: bytes, ContentType: mimeType,
      ContentLength: bytes.length, IfNoneMatch: "*", Metadata: { sha256 } }), { abortSignal });
    const remote = await client.send(new HeadObjectCommand({ Bucket: locator.storageBucket, Key: key }), { abortSignal });
    if (remote.ContentLength !== bytes.length || remote.ContentType !== mimeType || remote.Metadata?.sha256 !== sha256) throw new Error("Checklist upload verification failed.");
  } else {
    if (config.provider !== "azure_blob" || config.containerName !== locator.storageContainer) throw new Error("Checklist write provider changed.");
    const blob = getAzureService(config).getContainerClient(locator.storageContainer).getBlockBlobClient(key);
    await blob.uploadData(bytes, { conditions: { ifNoneMatch: "*" }, blobHTTPHeaders: { blobContentType: mimeType }, metadata: { sha256 }, abortSignal: AbortSignal.timeout(60_000) });
    const remote = await blob.getProperties({ abortSignal: AbortSignal.timeout(60_000) });
    if (remote.contentLength !== bytes.length || remote.contentType !== mimeType || remote.metadata?.sha256 !== sha256) throw new Error("Checklist upload verification failed.");
  }
}
export async function readChecklistPrivateObjectBuffer(locator: PrivateObjectLocator, expectedBytes: number, sha256: string): Promise<Buffer> {
  locator = checklistPhysicalLocator(locator);
  const key = locator.storageProvider === "s3" ? locator.storageObjectKey : locator.storageBlobName;
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 100_000_000 || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid checklist read metadata.");
  const properties = await statPrivateObject(locator);
  if (properties.byteCount !== expectedBytes) throw new Error("Checklist object length mismatch.");
  const abortSignal = AbortSignal.timeout(60_000);
  let body: NodeJS.ReadableStream | undefined;
  if (locator.storageProvider === "s3") {
    const config = readSeaweedFSConfig(true)!;
    if (config.bucket !== locator.storageBucket) throw new Error("Checklist bucket mismatch.");
    const response = await getSeaweedFSClient(config).send(new GetObjectCommand({ Bucket: locator.storageBucket, Key: key, IfMatch: quotedEtag(properties.etag) }), { abortSignal });
    body = response.Body as NodeJS.ReadableStream | undefined;
  } else {
    const config = readAzureBlobConfig(true)!;
    if (config.containerName !== locator.storageContainer) throw new Error("Checklist container mismatch.");
    const response = await getAzureService(config).getContainerClient(locator.storageContainer).getBlobClient(key).download(0, undefined, {
      abortSignal, conditions: properties.etag ? { ifMatch: properties.etag } : undefined,
    });
    body = response.readableStreamBody;
  }
  if (!body) throw new Error("Checklist object has no content.");
  const stream = Readable.from(body as AsyncIterable<Uint8Array>), output = Buffer.allocUnsafe(expectedBytes), hash = createHash("sha256");
  let count = 0;
  try {
    for await (const part of stream) {
      abortSignal.throwIfAborted(); const chunk = Buffer.from(part);
      if (count + chunk.length > expectedBytes) throw new Error("Checklist object exceeds declared length.");
      chunk.copy(output, count); count += chunk.length; hash.update(chunk);
    }
    if (count !== expectedBytes || hash.digest("hex") !== sha256) throw new Error("Checklist object integrity mismatch.");
    return output;
  } finally { stream.destroy(); (body as Readable).destroy?.(); }
}
/** Caller must hold a durably committed, confirmed pending-evidence tombstone
 * lease. This is never used as rollback compensation after unknown SQL commit. */
export async function deleteChecklistPrivateObject(locator: PrivateObjectLocator): Promise<boolean> {
  locator = checklistPhysicalLocator(locator);
  const key = locator.storageProvider === "s3" ? locator.storageObjectKey : locator.storageBlobName;
  const qa = configuredPortalEnvironment() === "qa";
  try {
    if (locator.storageProvider === "s3") {
      const config = readSeaweedFSConfig(true)!;
      if (config.bucket !== locator.storageBucket) throw new Error("Checklist bucket mismatch.");
      const client = getSeaweedFSClient(config);
      const abortSignal = AbortSignal.timeout(60_000);
      // S3 can acknowledge deleting a nonexistent key. QA cannot infer that a
      // historical, unscoped object was removed merely because the new key is absent.
      if (qa) await client.send(new HeadObjectCommand({ Bucket: locator.storageBucket, Key: key }), { abortSignal });
      await client.send(new DeleteObjectCommand({ Bucket: locator.storageBucket, Key: key }), { abortSignal });
    } else {
      const config = readAzureBlobConfig(true)!;
      if (config.containerName !== locator.storageContainer) throw new Error("Checklist container mismatch.");
      const deleted = await getAzureService(config).getContainerClient(locator.storageContainer).getBlobClient(key).deleteIfExists({ abortSignal: AbortSignal.timeout(60_000) });
      if (qa && !deleted.succeeded) return false;
    }
    return true;
  } catch (error) { if (storageStatusCode(error) === 404) return !qa; throw error; }
}
