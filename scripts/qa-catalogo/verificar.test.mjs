import test from 'node:test'
import assert from 'node:assert/strict'
import {evaluate, timers,checks} from './verificar.mjs'
const now=Date.parse('2026-12-17T14:00:00.000Z')
function example(mode='consulta') {
  const data={target:'qa',run:'QA-20261217-DEMO',mode,webSha:'a'.repeat(40),apiSha:'b'.repeat(40),
    webDigest:'a'.repeat(64),apiDigest:'b'.repeat(64),sqlManifestDigest:'c'.repeat(64),profileDigest:'d'.repeat(64)}
  const list=mode==='consulta'?checks:[...checks,'previewYPropuestaSinActivar']
  return [{...data,maxPickerMs:800,maxDirectoryMs:2000},
    {...data,observedAt:new Date(now).toISOString(),
      timers:Object.fromEntries(timers.map(x=>[x,'disabled'])),
      checks:Object.fromEntries(list.map((x,i)=>[x,{result:'PASS',evidence:'EV-'+(100+i)}])),
      pickerMs:Array(20).fill(450),directoryMs:Array(20).fill(850)}]
}
for (const m of ['consulta','propuesta']) test('Ejemplo coherente '+m,()=>assert.deepEqual(evaluate(...example(m),now),[]))
for(const [name,edit] of Object.entries({
  destino:o=>o.target='production', api:o=>o.apiSha='d'.repeat(40),perfil:o=>o.profileDigest=null,
  reloj:o=>o.observedAt='2026-12-17T12:00:00.000Z', futuro:o=>o.observedAt='2026-12-17T14:01:00.000Z',
  cron:o=>delete o.timers.processCatalogRefresh, limpieza:o=>o.timers.checklistEvidenceSweep='enabled',
  correo:o=>o.checks.correoCapturadoSinSalida.result='SKIP', objeto:o=>o.checks.objetoPrivadoYLectura=null,
  permiso:o=>delete o.checks.denegadoYRevocacion, ajeno:o=>o.extra=true,
  repetida:o=>o.checks.catalogoYUsuarios.evidence='EV-100', poco:o=>o.pickerMs.pop(),
  lento:o=>o.pickerMs.fill(900,18),tipo:o=>o.directoryMs[0]='22', ejecucion:o=>o.run='QA-20261217-OTRA',
  falso:o=>o.mode='propuesta', campos:o=>o.checks.saludYProteccion.datos='no permitido'
})) test('Bloquea '+name,()=>{const [p,o]=example();edit(o);assert.ok(evaluate(p,o,now).length)})
test('Falta prueba de propuesta',()=>{const [p,o]=example('propuesta');delete o.checks.previewYPropuestaSinActivar;assert.ok(evaluate(p,o,now).length)})
test('El p95 usa el rango 19 de 20',()=>{const [p,o]=example();o.pickerMs[0]=900;assert.deepEqual(evaluate(p,o,now),[])})
test('Rechaza un presupuesto ausente',()=>{const [p,o]=example();p.maxPickerMs=null;assert.ok(evaluate(p,o,now).length)})
