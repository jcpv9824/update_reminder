// Valida evidencia local. Nunca invoca endpoints ni concede autorización.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
export const timers = [
  "generateDailyUpdateTasks",
  "sendScheduledReminders",
  "sendOverdueAlerts",
  "sendAdministrativeReminders",
  "sendBlockedReminders",
  "processEmailOutbox",
  "processCatalogRefresh",
  "checklistEvidenceSweep"
]
export const checks = [
  "destinoWebApiQA",
  "sqlAisladoTLS150",
  "saludYProteccion",
  "perfilEfectivo",
  "publicacionAutorizada",
  "catalogoYUsuarios",
  "denegadoYRevocacion",
  "checklistDirectoYFicha",
  "relacionYLicencia",
  "objetoPrivadoYLectura",
  "correoCapturadoSinSalida",
  "sinEfectosYReconciliado",
  "recuperacionPreparada"
]
const versions = ["webSha","apiSha","webDigest","apiDigest","sqlManifestDigest","profileDigest"]
const common = ['target','run','mode', ...versions]
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const exact = (v, keys) => record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k))
const valid = (v, re) => typeof v === 'string' && re.test(v)
const metric = v => Number.isSafeInteger(v) && v > 0
export function evaluate(plan, observed, now=Date.now()) {
  const issues = []
  if (!exact(plan,[...common,'maxPickerMs','maxDirectoryMs']) ||
      !exact(observed,[...common,'observedAt','timers','checks','pickerMs','directoryMs']))
    return ['Estructura incompleta o campos desconocidos']
  if (plan.target !== 'qa' || observed.target !== 'qa') issues.push('Destino fuera de QA')
  if (!valid(plan.run,/^QA-[0-9]{8}-[A-Z0-9]{4,16}$/) || plan.run !== observed.run) issues.push('Ejecución incorrecta')
  if (!['consulta','propuesta'].includes(plan.mode) || plan.mode !== observed.mode) issues.push('Alcance incorrecto')
  for(const k of versions) {
    if (!valid(plan[k], k.endsWith('Sha') ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/) ||
        /^0+$/.test(plan[k]) || plan[k] !== observed[k]) issues.push('Identidad ausente o diferente en '+k)
  }
  const d = observed.observedAt
  const t = Date.parse(typeof d === 'string' ? d : '')
  if (!Number.isFinite(t) || new Date(t).toISOString() !== d || t>now || now-t>3600000)
    issues.push('Evidencia fuera de la ventana de 60 minutos o fecha UTC inválida')
  if (!exact(observed.timers,timers)) issues.push('Inventario de temporizadores distinto')
  for(const name of timers) if (observed.timers?.[name] !== 'disabled') issues.push('Sin aislamiento confirmado en '+name)
  const required = plan.mode==='propuesta' ? [...checks,'previewYPropuestaSinActivar'] : checks
  if (!exact(observed.checks,required)) issues.push('Inventario de pruebas distinto')
  const ids=new Set()
  for(const key of required) {
    const v=observed.checks?.[key]
    if (!exact(v,['result','evidence']) || v.result!=='PASS' ||
       !valid(v.evidence,/^EV-[0-9]{3,8}$/) || ids.has(v.evidence)) issues.push('Revisar '+key)
    else ids.add(v.evidence)
  }
  for(const [k,threshold] of [['pickerMs','maxPickerMs'],['directoryMs','maxDirectoryMs']]) {
    const samples=observed[k], limit=plan[threshold]
    if(!metric(limit) || !Array.isArray(samples) || samples.length<20 || !samples.every(metric))
      issues.push('Falta presupuesto o muestra válida para '+k)
    else {
      const p95 = [...samples].sort((a,b)=>a-b)[Math.ceil(samples.length*0.95)-1]
      if(p95>limit) issues.push('p95 de '+k+' supera el presupuesto ('+p95+' ms)')
    }
  }
  return issues
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(process.argv.length!==4) throw Error()
    const [plan,observed]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,'')))
    const issues=evaluate(plan,observed)
    console.log(issues.length ? 'BLOQUEADO\n'+issues.map(x=>'• '+x).join('\n') :
      'EVIDENCIA COHERENTE PARA REVISIÓN QA · '+plan.mode+' · Validar fuentes y vigencia. No autoriza producción.')
    process.exitCode=issues.length?1:0
  } catch {
    console.error('BLOQUEADO · Uso con archivos JSON válidos: node verificar.mjs plan.json observacion.json')
    process.exitCode=2
  }
}
