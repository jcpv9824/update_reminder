"""Candidato específico de la base Kind Rock identificada por hash. No publica ni cambia configuración."""
from pathlib import Path
import hashlib, sys, zipfile

root=Path(__file__).resolve().parents[2]
src=Path(sys.argv[1])
out=Path(sys.argv[2])
if hashlib.sha256(src.read_bytes()).hexdigest()!="2604f9d781b1cedc8f1711d6fe0f5833274f178e75edcf154ac469ea1582b9b3":
    raise SystemExit("Revisar de nuevo la base QA")
z=zipfile.ZipFile(src)
prefix="dist/src/lib/"
edits={}
for name in ("catalogCustomerRefresh","catalogSourcePublication","runtimeStatus","catalogCustomerSnapshotsSqlRepository","catalogObservedInventoryV2SqlRepository"):
    path=prefix+name+".js"
    edits[path]=(root/"api"/path).read_bytes()

# Mantener los lectores privados de programación de la base instalada.
# La vista usa el SQL del candidato, aislado de los consumidores operativos.
f=prefix+"catalogReconciledIdentitySql.js"
edits[prefix+"catalogDisplayOnly.js"]=(root/"api"/f).read_bytes()
edits[f]=z.read(f)+b'\nexports.catalogDisplayIdentitySql = require("./catalogDisplayOnly").catalogDisplayIdentitySql;\n'

# El lector en vivo de QA es propio de esta versión. Tras confirmar de nuevo el
# alcance y el perfil, una lectura ERP fallida vuelve al lector SQL autorizado.
f=prefix+"catalogQaLiveDirectory.js"
live=z.read(f).decode()
marker="    const material = Buffer.from(key, "
i=live.index(marker,live.index("qa_live_clients_scope_changed"))
live=live[:i]+"""    if (erp.length && data.size !== erp.length) {
        const saved = await fallback();
        if (inventory) return saved.state === "verified" ? { ...saved, state: "partial" } : saved;
        return { ...saved, showDocuments: true, partial: true,
            erp: saved.erp.map(source => data.has(source.sourceId.toLowerCase()) || source.state !== "verified"
                ? source : { ...source, state: "stale" }) };
    }
"""+live[i:]
if live.count("includeSagDirectory: true")!=1: raise SystemExit("Contrato distinto")
edits[f]=live.replace("includeSagDirectory: true","includeSagDirectory: true, displayOnly: true").encode()
# Los mapas del ZIP inicial no corresponden al nuevo JS.
skip={p+".map" for p in edits}
with zipfile.ZipFile(out,"x",zipfile.ZIP_DEFLATED,compresslevel=3) as archive:
    for path in z.namelist():
        if path not in skip: archive.writestr(path,edits[path] if path in edits else z.read(path))
    for path in edits.keys()-set(z.namelist()): archive.writestr(path,edits[path])
with zipfile.ZipFile(out) as candidate:
    for path in candidate.namelist():
        if candidate.read(path)!=(edits[path] if path in edits else z.read(path)): raise SystemExit("Paquete distinto")
print(len(edits), "cambios de código. SHA256",hashlib.sha256(out.read_bytes()).hexdigest())
