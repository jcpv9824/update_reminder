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
