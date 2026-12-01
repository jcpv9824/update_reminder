// Local disposable SQL Server only. No production, real clients, media providers, or email.
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
if (process.env.PORTAL_SAG_ENVIRONMENT !== "qa" ||
  process.env.SQL_DATABASE !== "PortalSAGWeb-TEST" ||
  process.env.SQL_SERVER_HOST !== "127.0.0.1,41486" ||
  process.env.SQL_USERNAME !== "portal_fixture_runtime_20261124") {
  console.error("This smoke test requires the dedicated Whats New QA clone on loopback.");
  process.exit(2);
}
const { getSqlPool, closeSqlPool } = require("../dist/src/lib/sql");
// Replace only bytes transport; keep the real media guards and SQL metadata.
const objects = require("../dist/src/lib/objectStorage");
const backing = new Map();
const objectPrefix = "qa086/" + randomUUID();
objects.getObjectStorageProvider = () => "seaweedfs";
objects.isObjectStorageConfigured = () => true;
objects.storePrivateObject = async ({ bytes, sha256, extension }) => {
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
  const storageObjectKey = `${objectPrefix}/${sha256}${extension}`;
  backing.set(storageObjectKey, Buffer.from(bytes));
  return { storageProvider: "s3", storageBucket: "qa086-local-memory", storageObjectKey, storageObjectEtag: '"fixture"' };
};
objects.readPrivateSeaweedFSBuffer = async (locator, size, sha256) => {
  assert.equal(locator.storageBucket, "qa086-local-memory");
  const bytes = backing.get(locator.storageObjectKey);
  assert(bytes && bytes.length === size && createHash("sha256").update(bytes).digest("hex") === sha256);
  return bytes;
};
process.env.WHATS_NEW_MEDIA_ENABLED = "true";
const { inspectWhatsNewMedia, uploadWhatsNewMedia, readWhatsNewMedia } = require("../dist/src/lib/whatsNewMedia");
const { mutate } = require("../dist/src/lib/whatsNewSqlWriteRepository");
const { listEntries, getEntry } = require("../dist/src/lib/whatsNewService");
const { query, areasFor } = require("../dist/src/lib/whatsNewSqlRepository");
const { buildActor } = require("../dist/src/lib/whatsNewAccess");
const { loadRoleDefinitions } = require("../dist/src/lib/roleDefinitionStore");
const ids = [process.env.WHATS_NEW_QA_AUTHOR_ID, process.env.WHATS_NEW_QA_SUPPORT_ID];
assert(ids.every(id => typeof id === "string" && /^(qa-|qnqa-)[a-z0-9-]+$/i.test(id)));
assert.notEqual(ids[0], ids[1]);

async function actorFor(db, id) {
  const [user] = await query(db, `SELECT source_id id,email,display_name displayName FROM security.users
    WHERE source_id=@id AND active=1 AND email LIKE N'%@example.invalid';`, { id });
  assert(user);
  const roles = (await query(db, `SELECT r.role_id id FROM security.user_roles r JOIN security.users u
    ON u.user_key=r.user_key WHERE u.source_id=@id;`, { id })).map(x => x.id);
  return buildActor({ ...user, roles }, await loadRoleDefinitions(), await areasFor(user.id));
}
const text = (value) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] });
const run = (actor, operation, entry, body) => mutate({ actor, operation, id: entry?.id ?? null,
  body, etag: entry?.etag ?? null, idempotencyKey: randomUUID() });

(async () => {
  const db = await getSqlPool();
  const [guard] = await query(db, "SELECT DB_NAME() AS db,CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) AS engine,OBJECT_ID(N'whats_new.entry_systems') AS bridge;");
  assert.equal(guard.db, "PortalSAGWeb-TEST");
  assert.equal(guard.engine, 15);
  assert(guard.bridge);
  const author = await actorFor(db, ids[0]);
  const support = await actorFor(db, ids[1]);
  const [action] = await query(db, "SELECT TOP(1) code FROM whats_new.action_catalog WHERE active=1 ORDER BY sort_order,code;");
  assert(action);
  const marker = "QAEditor086-" + randomUUID();
  const choices = ["sag_web", "sag_clasico", "sag_admin"];
  const draft0 = (await run(author, "create", null, { systems: [],
    routes: [{ via: "texto", viaText: "", submenus: [""], option: "" }] })).detail;
  assert(draft0);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ1sAAAAASUVORK5CYII=", "base64");
  const fixture = inspectWhatsNewMedia({ kind: "imagen", target: "que_cambio" }, "qa086.png", png);
  const uploadKey = randomUUID();
  const uploaded = await uploadWhatsNewMedia(author, draft0.id, uploadKey, fixture);
  const repeated = await uploadWhatsNewMedia(author, draft0.id, uploadKey, fixture);
  assert.equal(uploaded.fileId, repeated.fileId);
  assert.equal(backing.size, 1);
  await assert.rejects(readWhatsNewMedia(support, uploaded.fileId), e => [403,404].includes(e.status));
  const mediaDoc = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "Antes " }, { type: "inlineImage", attrs: { fileId: uploaded.fileId, width: 120 } },
    { type: "text", text: " después" },
  ] }] };
  const updated = (await run(author, "draft", draft0, { whatChanged: mediaDoc, editorLayoutVersion: 2 })).detail;
  const reread = await getEntry(author, updated.id);
  assert.deepEqual(reread.whatChanged, mediaDoc);
  await assert.rejects(run(author, "draft", reread, { whatChanged: text("Old editor") }), e => e.code === "editor_desactualizado");
  assert.deepEqual((await readWhatsNewMedia(author, uploaded.fileId)).bytes, png);
  await run(author, "delete", reread, {});
  for (let mask = 1; mask < 8; mask++) {
    const systems = choices.filter((_, index) => mask & (1 << index));
    const via = mask === 1 ? { via: "barra_lateral" } : { via: "texto", viaText: "Menú QA" };
    const entry = (await run(author, "create", null, { type: "rediseno", systems, initialTesterId: null,
      routes: [{ ...via, submenus: ["Pruebas de integración"], option: marker + "-" + mask }],
      whatChanged: text(marker), requiredActions: [{ actionCode: action.code, detail: text("Verificar selector de sistemas") }] })).detail;
    assert.deepEqual(entry.systems, systems);
    assert.equal(entry.type, "mejora");
    const read = await getEntry(author, entry.id);
    assert.deepEqual(read.systems, systems);
    assert.equal(read.routes[0].via, via.via);
    if (mask !== 1) assert.equal(read.routes[0].viaText, via.viaText);
    if (mask === 1) await assert.rejects(run(support, "delete", entry, {}), e => [403,404].includes(e.status));
    for (const system of systems) {
      const list = await listEntries(author, { system, type: "mejora", q: marker });
      assert.equal(list.items.filter(row => row.id === entry.id).length, 1);
    }
    await run(author, "delete", entry, {});
    const deleted = await listEntries(author, { q: marker });
    assert(!deleted.items.some(row => row.id === entry.id));
  }
  // Single synthetic customer snapshot for this scenario. The ERP lookup
  // contract itself is unchanged and is covered separately; never refresh it
  // or read a real customer for a test about optional assignment.
  const newEntry = (await run(author, "create", null, { type: "nuevo", systems: ["sag_admin"], initialTesterId: null,
    routes: [{ via: "texto", viaText: "Menú QA", submenus: ["Soporte"], option: marker + "-support" }],
    whatChanged: text(marker), requiredActions: [{ actionCode: action.code, detail: text("Revisar la novedad sin asignación") }] })).detail;
  await query(db, "UPDATE whats_new.entries SET client_name_text=N'Cliente sintético QA 086' WHERE source_id=@id AND status='borrador' AND what_changed_summary=@marker;",
    { id: newEntry.id, marker });
  const ready = await getEntry(author, newEntry.id);
  assert.equal(ready.clientName, "Cliente sintético QA 086");
  const published = (await run(author, "publish", ready, {})).detail;
  assert.equal(published.status, "sin_probar");
  assert.equal(published.initialTesterId, null);
  const queue = await listEntries(support, { tab: "sin_probar", system: "sag_admin", q: marker }, true);
  assert(queue.items.some(row => row.id === published.id && row.initialTesterId === null));
  const taken = (await run(support, "take", published, {})).detail;
  assert.equal(taken.status, "en_pruebas");
  await run(author, "delete", taken, {});
  console.log("PASS 7/7 system sets, incomplete draft, route reload, canonical type, unique filtered row, owner deletion, foreign denial, unassigned publish and Support take");
  console.log("PASS inline image persistence, old-editor denial, private read and upload replay (memory bytes transport + SQL Server)");
})().catch(error => {
  // Keep SQL driver diagnostics and fixture identities out of logs.
  console.error("QA suite failed:", error.code ?? error.name, error.status ?? "");
  process.exitCode = 1;
}).finally(closeSqlPool);
