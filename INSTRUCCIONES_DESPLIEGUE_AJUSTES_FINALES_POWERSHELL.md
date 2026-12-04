# Instrucciones de despliegue de últimos cambios con PowerShell

> **Guía histórica. No ejecutar estos pasos.** El procedimiento vigente para publicar la API y el frontend por separado está en [DESPLIEGUE.md](DESPLIEGUE.md).

Fecha: 2026-05-08

Estos pasos publican los cambios finales de flujo **Cliente → Dominio → Base de datos → Tareas**, responsables manuales opcionales, recordatorios por responsable, **Programaciones especiales** separadas de la frecuencia normal del dominio, el tablero agrupado de tareas, el modal amplio de detalle, la ventana visible de tareas, las frecuencias con fecha de fin opcional, la reorganización de **Alertas y correos**, el fix urgente del detalle de tareas para quitar acciones antiguas, la corrección para limpiar responsables específicos al volver al rol predeterminado, la carga segura de conexión de bases para tareas por rol y la regeneración limpia de tareas obsoletas.

No incluya contraseñas reales en Git, documentación, capturas, logs ni comandos.

## 1. Variables de trabajo

```powershell
$repo = "C:\Users\jcami\Desktop\Actualizaciones automáticas\erp-update-scheduler"
$resourceGroup = "rg-erp-update-scheduler-prod"
$functionApp = "erpupdsch4645-api"
$apiBaseUrl = "https://erpupdsch4645-api.azurewebsites.net/api"
```

## 2. Revisar cambios antes de enviar a Git

```powershell
Set-Location $repo
git status
git diff -- README.md DESPLIEGUE.md CAMBIOS_V6.md
git diff -- api/src frontend/src
```

Verifique especialmente que no se incluyan secretos, que los cambios de frecuencia usen `origin = "domain_default"` para dominios y `origin = "special"` para **Programaciones especiales**, que al volver a **Usar rol predeterminado** se envíe `assignedUserIds = []` con `reminderRecipientsMode = "roleUsers"`, que la conexión de bases se cargue con `GET /api/databases/{id}/access-info?taskId=...` sin contraseña, y que `POST /api/tasks/generate` devuelva `created`, `updated`, `obsoleted` y `skipped`.

## 3. Ejecutar pruebas y build del backend

```powershell
Set-Location "$repo\api"
npm install
npm test
npm run build
```

## 4. Crear ZIP y desplegar backend

```powershell
Set-Location "$repo\api"
Remove-Item .\api-deploy-full.zip -ErrorAction SilentlyContinue
tar -a -c -f api-deploy-full.zip host.json package.json package-lock.json dist node_modules

az functionapp deployment source config-zip `
  --resource-group $resourceGroup `
  --name $functionApp `
  --src api-deploy-full.zip

az functionapp restart `
  --resource-group $resourceGroup `
  --name $functionApp
```

## 5. Verificar backend

```powershell
az functionapp function list `
  --resource-group $resourceGroup `
  --name $functionApp `
  --output table
```

Confirme que existan las funciones de tareas, reportes, dominios, frecuencias y configuración de correos. En especial:

- `generateDailyUpdateTasksManual`
- `mastersReportSendEmail`
- funciones de `domains`
- funciones de `schedules`
- funciones de `tasks`

## 6. Ejecutar pruebas y build del frontend

```powershell
Set-Location "$repo\frontend"
"VITE_API_BASE_URL=$apiBaseUrl" | Out-File -FilePath .env.production -Encoding utf8
npm install
npm test
npm run build
```

El build debe generar `frontend\dist`. El archivo `frontend\public\staticwebapp.config.json` debe copiarse a `frontend\dist\staticwebapp.config.json` para evitar 404 al refrescar rutas como `/tareas`.

## 7. Desplegar frontend

Si el frontend se despliega por GitHub Actions de Azure Static Web Apps, use Git:

```powershell
Set-Location $repo
git status
git add README.md DESPLIEGUE.md CAMBIOS_V6.md INSTRUCCIONES_DESPLIEGUE_AJUSTES_FINALES_POWERSHELL.md
git add api/src frontend/src frontend/public/staticwebapp.config.json
git commit -m "Reconcilia tareas obsoletas al generar"
git push
```

Si se despliega manualmente con SWA CLI o el método actual del proyecto, publique el contenido de:

```powershell
$repo\frontend\dist
```

## 8. Pruebas manuales después del despliegue

### 8.1 Configuración recomendada de P&A

1. Inicie sesión como administrador.
2. Abra **Alertas y correos**.
3. Pulse **Usar configuración recomendada de P&A**.
4. Verifique remitente `info@pya.com.co`, servidor `smtp.office365.com`, puerto `587`, proveedor `SMTP` y URL pública.
5. Abra **Configuración SMTP avanzada**.
6. Configure la contraseña SMTP solo si necesita cambiarla.
7. Guarde.

La contraseña no debe mostrarse, no debe volver por API y no debe guardarse en Cosmos DB.

### 8.2 Correo de prueba

1. En **Alertas y correos**, vaya al bloque final **Correo de prueba**.
2. Escriba un destinatario válido.
3. Pulse **Enviar correo de prueba**.
4. Verifique mensaje de éxito o error en español.

### 8.3 Reporte maestro manual

1. Abra **Reporte maestro de clientes/dominios/empresas**.
2. Escriba destinatarios separados por punto y coma, por ejemplo:

```text
correo1@empresa.com; correo2@empresa.com
```

3. Pulse **Enviar reporte**.
4. Verifique que el reporte no incluya contraseñas, usuarios SQL, cadenas de conexión completas, secretos ni tokens.

### 8.4 Flujo Cliente → Dominio → Base

1. Cree un cliente.
2. Use **Guardar y agregar dominio**.
3. Cree un dominio con frecuencia semanal y, si aplica, fecha de fin.
4. Use **Guardar y agregar base de datos**.
5. Cree una base asociada al dominio.
6. Confirme que la base muestra la frecuencia heredada y no pide frecuencia propia.

### 8.4.1 Responsables y recordatorios

1. En **Dominios**, cree o edite un dominio con frecuencia automática.
2. Deje **Responsable de actualización → Usar rol predeterminado**.
3. Guarde y genere tareas. La tarea de dominio debe quedar sin `assignedUserIds` y con rol **Actualizador de dominios**.
4. Vuelva a editar el dominio y seleccione **Asignar responsable específico**.
5. Seleccione una o varias personas activas.
6. Guarde y genere tareas. La tarjeta debe mostrar esos nombres y el badge **Asignado a ti** cuando corresponda.
7. Repita con **Responsable de bases de datos asociadas** para validar que las tareas heredadas de bases se asignen al responsable manual de bases.
8. Confirme que los recordatorios se envían a responsables manuales cuando existen y al rol cuando no existen.

### 8.4.1.1 Volver de responsable específico a rol

1. En **Dominios**, edite el dominio de prueba, por ejemplo `demo.sagerp.cloud`.
2. Seleccione **Asignar responsable específico** y elija a Rodrigo Kammerer.
3. Guarde y pulse **Generar tareas ahora**.
4. Confirme que la tarjeta muestra **Rodrigo Kammerer — Dominios por actualizar**.
5. Vuelva a editar el mismo dominio.
6. Cambie a **Usar rol predeterminado**.
7. Guarde y pulse **Generar tareas ahora**.
8. Confirme que la tarjeta ya no muestra Rodrigo Kammerer.
9. Confirme que la tarjeta muestra **Actualizador de dominios — Dominios por actualizar**.
10. Confirme que usuarios con rol **Actualizador de dominios** pueden atenderla si no hay `assignedUserIds`.

### 8.4.2 Programaciones especiales

1. Abra **Programaciones especiales**.
2. Confirme el texto de ayuda: la frecuencia normal se configura desde **Dominios**.
3. Verifique que no aparezcan las frecuencias normales de dominios.
4. Cree una programación especial y confirme que sí aparece en la tabla.
5. En el API, `GET /api/schedules?origin=special` debe devolver solo programaciones especiales.

### 8.5 Generar tareas ahora

1. Abra **Tareas** como admin o administrador de clientes.
2. Pulse **Generar tareas ahora**.
3. Verifique mensaje con creadas, actualizadas, obsoletas eliminadas y omitidas.
4. Confirme que el tablero muestra grupos dentro de la ventana `hoy - 7 días` a `hoy + 7 días`.
5. Abra **Ver detalle** y confirme que las tareas individuales están dentro del grupo.
6. Si había tareas pendientes de dominios/bases eliminados, deben desaparecer del tablero después de generar.

### 8.5.0 Regeneración limpia de tareas obsoletas

1. Cree un dominio de prueba, por ejemplo `https://sampedro.sagerp.cloud:54678/`.
2. Cree una base asociada y una frecuencia.
3. Pulse **Generar tareas ahora** y confirme que aparecen tareas de dominio/base.
4. Elimine o desactive el dominio/base según la regla de integridad del sistema.
5. Vuelva a **Tareas** y pulse **Generar tareas ahora**.
6. Confirme que el mensaje muestra **Obsoletas eliminadas** mayor a cero si había pendientes.
7. Confirme que las tareas pendientes de ese dominio/base ya no aparecen.
8. Confirme que una tarea completada histórica no se elimina automáticamente.
9. Revise auditoría y confirme eventos `task_obsoleted` sin secretos ni cadenas de conexión.

### 8.5.1 Tablero agrupado de tareas

1. Cree o genere varias tareas para el mismo día.
2. Confirme que la vista principal muestra grupos por responsable, fecha y tipo.
3. Confirme que no aparecen todos los dominios o bases como tarjetas principales.
4. Abra un grupo de dominios y use **Copiar dominio para publicar** o **Copiar todos los dominios pendientes (formato publicable)**.
5. Abra un grupo de bases y use **Copiar base**, **Copiar dominio** o **Copiar todas las bases pendientes**.
6. Marque una tarea como completada. Debe mostrar `Guardando` y luego `Guardado`.
7. Si una acción falla, debe verse `Error` y el botón **Reintentar** dentro de la fila.

### 8.5.2 Modal de detalle de tareas

1. En **Tareas**, abra un grupo con **Ver detalle**.
2. Confirme que el modal es amplio y que la tabla no queda cortada innecesariamente.
3. Para dominios, confirme que cada fila muestra:
   - Cliente.
   - Dominio registrado.
   - Dominio para publicar.
   - Estado.
   - Nota.
   - Acciones: **Copiar dominio para publicar** y **Completar**.
4. Confirme que arriba solo aparece **Copiar todos los dominios pendientes (formato publicable)**.
5. Confirme que no aparece **Copiar URLs completas** arriba.
6. Confirme que no aparecen **Iniciar**, **Bloquear**, **Reportar problema** ni **Copiar URL completa** como acciones normales.
7. Para bases, confirme que cada fila muestra:
   - Cliente.
   - Dominio para publicar.
   - Base / conexión con servidor, base, usuario y contraseña.
   - Estado.
   - Nota.
   - Acción: **Completar**.
8. Confirme que en la columna **Acciones** de bases solo aparece **Completar**; los botones **Copiar** de servidor/base/usuario/contraseña deben estar dentro de **Base / conexión**.
9. Use **Ver** o **Copiar** contraseña solo cuando sea necesario. La contraseña se obtiene bajo demanda desde el backend y no se carga en la lista de tareas.
10. Abra un grupo por rol **Actualizador de bases de datos — Bases de datos por actualizar** y confirme que cada fila deja de mostrar **Cargando conexión...**.
11. Abra un grupo asignado a Rodrigo Kammerer u otro usuario específico y confirme que también carga la conexión.
12. Inicie sesión con un usuario sin permiso y confirme que aparece **No tienes permiso para ver esta conexión.**.
13. Verifique en el frontend compilado que no existan acciones antiguas:

```powershell
Set-Location "$repo\frontend"
Select-String -Path .\dist\assets\*.js `
  -Pattern "Copiar URLs completas","Copiar URL completa","Iniciar","Reportar problema","Bloquear"
```

El comando no debe devolver resultados.

### 8.6 Actualizadores

1. Inicie sesión con rol **Actualizador de dominios** o **Actualizador de bases de datos**.
2. Abra **Tareas**.
3. Abra un grupo asignado a su usuario o permitido por su rol.
4. Copie la información necesaria y pulse **Completar**.
5. Si tuvo problemas, marque la casilla dentro de la confirmación y describa el problema.
