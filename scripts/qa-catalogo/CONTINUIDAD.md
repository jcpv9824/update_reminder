# Continuidad del catálogo en Kind Rock | 23 de diciembre de 2026

[Portal QA](https://kind-rock-0164ded0f.3.azurestaticapps.net). API activa `20261223195445.zip`, web `index-Bqf4mgjW.js`. Se verificaron los hashes servidos. La API respondió 200 en estado y 401 sin sesión en siete rutas protegidas. Los temporizadores se mantuvieron en su configuración parcial previa. Este ejercicio es independiente del piloto sin temporizadores de PROTOCOLO.md.

## Repetir la prueba de integración

Usar una copia descomprimida del ZIP de la API de Kind Rock con sus dependencias, en un proceso Node independiente. Definir QA_PROFILE_FILE con la ruta absoluta del perfil SQL de QA de solo lectura. Desde la raíz del repositorio ejecutar en PowerShell

```powershell
$prueba = (Resolve-Path scripts/qa-catalogo/continuidad.cjs).Path
Push-Location $directorioDelPaqueteExtraido
try {
  node $prueba
  if ($LASTEXITCODE) { throw 'Falló la prueba de continuidad' }
} finally { Pop-Location }
```

El proceso sustituye las fuentes externas y redirige las consultas del paquete a variables de tabla en PortalSAGWeb-TEST. No modifica publicaciones compartidas. La prueba requiere revisar esas sustituciones si cambia el esquema. El empaquetador de esta versión exige el ZIP base exacto anterior. Conservar la adaptación de lectura directa en la siguiente versión de QA y ejecutar la prueba sobre el ZIP que se vaya a publicar.

| Caso | Clientes | Dominios | Bases | Licencias por cliente |
|---|---|---|---|---|
| Publicación correcta | 1 | 1 | 1 | 1 |
| Intento fallido con publicación previa | 1 parcial | 1 parcial | 1 parcial | 1 parcial |
| Permiso revocado | 0 | 0 | 0 | 0 |
| Perfil cambiado | 0 | 0 | 0 | 0 |
| Además falla la consulta directa ERP | 1 parcial | 1 parcial | 1 parcial | Usa publicación |

La fecha indica cuándo se observó por última vez la fuente con éxito. El respaldo exige una publicación sellada, con acceso vigente y versiones compatibles. Solo aplica a consulta. Las pruebas no provocan una caída externa ni validan el navegador autenticado.

## Producción

A las 14:57 de Bogotá la última observación correcta del ERP era de las 12:45, con vigencia hasta las 13:15. Siete ciclos agotaron cinco intentos cada uno. SAG Admin siguió publicando. La duración por intento de unos 45 segundos apunta al límite del proceso. La lectura desde la estación terminó en 16,2 segundos, incluidos 11,1 de comprobación del esquema. No reproduce la ruta de red desde Azure.

Antes de atribuirlo a una fase concreta, medir en la función de producción los tiempos de conexión, esquema, páginas y publicación, y registrar el tipo de error sin consultas, secretos ni datos de clientes. No se desplegó en producción.

## Modelo de producción antes de publicar

Con Node 22, desde la raíz de api compilada y QA_PROFILE_FILE definido para TEST, ejecutar
`node ../scripts/qa-catalogo/continuidad.cjs --modelo-produccion`. El adaptador sustituye el nombre lógico solo en la consulta de lectura. La guarda inicial de la base QA permanece intacta. Verificar el caso vigente, intento fallido, acceso revocado, cambio de perfil y el límite de 24 horas a ambos lados. Las cuatro consultas deben conservar los registros hasta el límite con SAG Admin vigente y retirarlos al vencer. Un respaldo no habilita operaciones.

## Lecturas diferidas y selector del 29 de diciembre

Para las versiones que consultan publicaciones de SQL en ambas instalaciones, ejecutar desde la raíz con QA_PROFILE_FILE de TEST y cada paquete extraído con sus dependencias.

```powershell
$prueba = (Resolve-Path scripts/qa-catalogo/continuidad.cjs).Path
foreach ($variante in @('qa','produccion')) {
  $dir = if ($variante -eq 'qa') { $paqueteQA } else { $paqueteProduccion }
  $modo = if ($variante -eq 'qa') { '--solo-publicado' } else { '--modelo-produccion' }
  Push-Location -LiteralPath $dir -ErrorAction Stop
  try {
    node $prueba $modo --selector --licencias
    if ($LASTEXITCODE) { throw "Falló continuidad de $variante" }
  } finally { Pop-Location }
}
```

Con --licencias, comprobar las dos direcciones de la relación. La empresa ficticia tiene solo el módulo A. El diccionario debe incluir todos los módulos reconocidos, cada consulta por otro código debe devolver cero clientes y una revocación debe ocultar también el diccionario. El diccionario por sí solo no concede licencias operativas.

La rama de producción se simula en tablas variables de TEST. No cambiar el destino físico. En las cuatro vistas validar primero registros y paginación, después documentos opcionales. Repetir con nueva revisión, otra cuenta y acceso revocado. Medir primera carga y repetición por separado. Registrar duración, cantidad y estado sin nombres, búsquedas, documentos ni identificadores. En Checklists escribir tres letras, confirmar coincidencias y seleccionar sin guardar. Una publicación expirada puede servir para consulta dentro del límite permitido, nunca para crear un checklist. Una sesión sin acceso ERP debe indicar el motivo. Ante un error de autorización, una vista vacía inesperada o documentos cruzados, detener la promoción.

Para la migración 094 usar una sesión de migración independiente, respaldo reciente y los lotes de Render-CatalogErpIdentityMigration.ps1 con Rehearse y luego Apply por entorno. Comprobar Status con Render-CatalogErpIdentityMaintenance.ps1 y ejecutar Backfill en lotes cortos con seguimiento de bloqueos y duración de publicación. Rollback restaura el procedimiento 065, conserva las tablas auxiliares y el historial. No conceder al usuario de la aplicación acceso al esquema migration.

## Programación sin efectos externos

Agregar `--programacion` a los dos comandos de continuidad. Se consulta el cliente de prueba, se verifica su dominio y su base y se descartan otro ambiente, otra licencia y la lectura revocada. En la variante de QA se verifica además el rechazo de una base incompatible con el dominio elegido. Con la API de QA que incluye la vista previa conjunta, añadir `--consulta-doble` para comparar por valor las dos páginas originales y el resultado conjunto, con y sin permiso. El tiempo incluye los viajes de red y el montaje de las tablas de prueba.

Para ensayar el guardado directo, usar exclusivamente la variante de Kind Rock que incluye el servicio catalogScheduleDirectSave. Con QA_PROFILE_FILE de TEST, ejecutar desde la carpeta del paquete extraído el archivo `scripts/qa-catalogo/guardado-aislado.cjs` por su ruta absoluta con Node 22. El servicio y la construcción de la definición proceden del paquete. Las pruebas sustituyen la autorización del destino, la reserva, la lectura del borrador y el adaptador de persistencia. Solo escriben en una tabla temporal de sesión y revierten la transacción de SQL TEST. No habilitan destinos, no ejercitan disparadores de tablas reales y no demuestran que una cuenta tenga autoridad operativa.

Para distinguir autorización de consulta y operación, verificar por separado las aprobaciones de módulos, vínculos físicos, responsables y población. Si faltan, conservar la consulta y bloquear la acción. No inferir una asociación física desde un nombre o código coincidente.
