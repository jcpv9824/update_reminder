// Ejecutar en un proceso independiente con el paquete de QA descomprimido como directorio actual.
const requireQA = require("node:module").createRequire(require("node:path").resolve("package.json"));
const sql=requireQA("mssql"), fs=require("fs");
(async()=>{const p=Object.fromEntries(fs.readFileSync(process.env.QA_PROFILE_FILE,"utf8").replace(/^\uFEFF/,"").split(/\r?\n/).filter(l=>/^(SQL_[A-Z_]+|PORTAL_SAG_ENVIRONMENT)=/.test(l)).map(l=>[l.slice(0,l.indexOf("=")),l.slice(l.indexOf("=")+1)]));
if(p.SQL_DATABASE!=="PortalSAGWeb-TEST"||p.PORTAL_SAG_ENVIRONMENT!=="qa"||!p.SQL_PASSWORD)throw Error();
const [server,port]=p.SQL_SERVER_HOST.split(",");
const pool=await sql.connect({server,port:Number(port),user:p.SQL_USERNAME,password:p.SQL_PASSWORD,database:p.SQL_DATABASE,options:{encrypt:true,trustServerCertificate:false},connectionTimeout:30000,requestTimeout:30000});
const assert=require("node:assert/strict");
const lib=k=>requireQA('./dist/src/lib/'+k);
const s=lib("catalogCustomerSnapshotsSqlRepository"),v=lib("catalogObservedInventoryV2SqlRepository"),dir=lib("catalogCustomerDirectory");
const scope={actorId:"fixture",allowedSourceIds:new Set(["00000000-0000-4000-8000-000000000001"]),environment:"qa",matchKeyVersion:1,includeSagDirectory:true,displayOnly:true};
// Simula la rama de produccion solo en variables de tabla de QA.
// La guarda de DB_NAME en continuidad.sql sigue activa.
const productionModel=process.argv.includes("--modelo-produccion");
if(productionModel) scope.environment="production";
let init=fs.readFileSync(__dirname+"/continuidad.sql","utf8");
if(productionModel) init=init.replaceAll("'qa'","'production'");
let scenario='normal';
const Request=sql.Request;
const realQuery=Request.prototype.query;
lib('sqlTransaction').runSqlTransaction=async fn=>fn(pool);
Request.prototype.query=async function(q){
if(productionModel) q=q.replaceAll("DB_NAME()", "N'PortalSAGWeb'");
const isolated=q.replace(/\b(?:core|settings|security)\.(\w+)/g,"@$1");
if(/\b(?:core|settings|security)\./i.test(isolated))throw Error("not isolated");
this.input("scenario",sql.VarChar(15),scenario);

try{return await realQuery.call(this,init+isolated)}catch(e){console.log('sql',e.number,e.lineNumber,e.code);throw e}
}
if(process.argv.includes("--selector")){
 // Perfil aislado. Solo se usan las tablas locales declaradas en continuidad.sql.
 Object.assign(process.env,{PORTAL_SAG_ENVIRONMENT:scope.environment,PORTAL_CATALOG_MATCH_KEY_VERSION:"1",
   PORTAL_CATALOG_CLIENTS_READ_ENABLED:"true"});
 const picker=lib("checklistErpClients");
 const actor={id:"fixture",canCreate:true};
 const query=()=>picker.findChecklistErpClients(actor,{q:"pru"});
 const measure=async label=>{
   const start=performance.now();
   const rows=await query();
   assert.equal(rows.length,1);
   assert.equal(rows[0].name,"Prueba");
   console.log(label,"ms",Math.round(performance.now()-start));
   return rows[0].id;
 };
 const id=await measure("selector sin cache");
 assert.equal(await measure("selector con cache"),id);
 assert.deepEqual(await picker.findChecklistErpClients(actor,{q:"ausente"}),[]);
 scenario="revoked";
 await assert.rejects(query,e=>e.status===403);
 await assert.rejects(picker.resolveChecklistErpClient(actor,id,pool),e=>e.status===403);
 scenario="normal";
 console.log("selector: coincidencia, vacio autorizado y revocacion OK");
}
if(!productionModel && !process.argv.includes("--solo-publicado")){
Object.assign(process.env,{PORTAL_SAG_ENVIRONMENT:scope.environment,SQL_DATABASE:"PortalSAGWeb-TEST",PORTAL_QA_LIVE_CLIENTS_ENABLED:"true",PORTAL_CATALOG_MATCH_KEY_SECRET_NAME:"fixture",PORTAL_CATALOG_MATCH_KEY_SECRET_VERSION:"a".repeat(32)});
const allowed=scope.allowedSourceIds;
const bindings=["erp-customers","sag-admin"].map((role,i)=>({id:"00000000-0000-4000-8000-00000000000"+(i+1),role,canReadCurrentProfile:true,state:"active",environment:"qa",contractVersion:i?"sag_admin_v2":"erp_v1",issuerScope:"CO:NIT"}));
lib("sql").getSqlPool=async()=>pool;
lib("catalogSourcePublication").parseCatalogSagPolicy=()=>({scopesByCountry:new Map()});
lib("keyVault").getSecret=async()=> "a".repeat(64);
lib("catalogSourceBindingsSqlRepository").readSqlCatalogSourceBindings=async()=>bindings;
lib("catalogSourceAccessSqlRepository").readAuthorizedCatalogSourceIds=async()=>allowed;
lib("catalogCustomerRefreshService").loadCatalogSourceTransport=async()=>({});
let calls=0;
const queries=lib("catalogExternalSourceQueries");
queries.readCatalogExternalSource=async()=>{calls++;throw new Error("simulated timeout")};
queries.readCatalogSagDiscoveryV2=queries.readCatalogSagDiscoveryV2WithTargets=async()=>({status:"complete",customers:[],companies:[],databaseNames:[]});
const live=lib('catalogQaLiveDirectory');
scenario='failed';
const saved=await live.readQaLiveClients('fixture',allowed,1);
const result=dir.buildCatalogCustomerDirectory(saved,{state:'active_or_unverified',web:'in_web'});
assert.ok(calls);
console.log("live timeout clientes",result.total,result.partial);
assert.equal(result.total,1);
assert.equal(result.partial,true);
for (const view of ['domains','databases']) {
 const x=await live.readQaLiveInventory("fixture",allowed,1,view,()=>{throw Error("expected fallback")},()=>v.readSqlCatalogObservedInventoryV2({...scope,view,page:1,pageSize:25}));
 console.log("live timeout",view,x.total,x.state);
 assert.equal(x.total,1);
 assert.equal(x.state,'partial');
}
}
const baseline = new Map();
for (scenario of ["normal","failed","revoked","changed",...(productionModel ? ["expired","too_old"] : [])]) {
 const stale=scenario==="failed"||scenario==="expired";
 const ok=stale||scenario==="normal";
 if(process.argv.includes("--licencias")){
   const input={...scope,view:"licenses",page:1,pageSize:25};
   const available=await v.readSqlCatalogObservedInventoryV2({...input,tab:"available"});
   const byLicense=await v.readSqlCatalogObservedInventoryV2({...input,tab:"licenseCustomers",code:"A"});
   assert.equal(byLicense.total,+ok);
   if(scenario==="revoked") assert.equal(available.total,0);
   if(scenario==="normal"){
     const names=lib("catalogLicenseDisplayNames").catalogLicenseDisplayNames;
     assert.deepEqual(Object.fromEntries(available.items.map(row=>[row.code,row.name])),names);
     for(const {code} of available.items){
       const matches=await v.readSqlCatalogObservedInventoryV2({...input,tab:"licenseCustomers",code});
       assert.equal(matches.total,code==="A"?1:0);
     }
   }
   console.log("licencias",scenario,available.total,byLicense.total);
 }
 const data=await s.readSqlCatalogCustomerSnapshots(scope);
 const page=dir.buildCatalogCustomerDirectory(data,{state:"active_or_unverified",web:"in_web"});
 console.log(scenario,"clientes",page.total,page.partial);
 assert.equal(page.total,+ok);
 if(ok)assert.equal(page.partial,stale);
 if(stale)assert.equal(page.sources[0].revisionState,"stale");
 for(const view of ["domains","databases","licenses"]){
 const r=await v.readSqlCatalogObservedInventoryV2({...scope,view,page:1,pageSize:25,...(view==="licenses"?{tab:'customers'}:{})});
 console.log(scenario,view,r.total,r.state);
 assert.equal(r.total,+ok);
 if (scenario==="normal") baseline.set(view,r.items);
 if (stale) assert.deepEqual(r.items,baseline.get(view));
 if (ok && view==="domains") assert.equal(r.items[0].name,"prueba.example");
 if (ok && view==="databases") assert.equal(r.items[0].name,"DB_PRUEBA");
 if(stale)assert.equal(r.state,"partial");
 if(ok && view==='licenses')assert.equal(r.items[0].licenses.length,1)
 }
}
})().catch(e=>{console.log("failed",e.code,e.name,e.stack?.split("\n").filter(l=>l.includes("at ")).slice(0,3));process.exitCode=1}).finally(()=>sql.close())
