# Qué hay de nuevo: sistemas, rutas y editor

## Contratos y compatibilidad

- El formulario ofrece «Mejora o rediseño». Usa el código `mejora` para escrituras nuevas y presenta el código histórico `rediseno` con la misma etiqueta. El filtro cubre ambos. No se reescriben revisiones ni reportes guardados.
- `systems` es un conjunto ordenado de `sag_web`, `sag_clasico`, `sag_admin`. Se escribe en `whats_new.entry_systems` dentro de la transacción de la entrada. La columna `entries.system_code` conserva el primero del conjunto como espejo de compatibilidad. Una entrada que incluye dos sistemas se cuenta una vez; cualquiera de sus sistemas la encuentra.
- La ruta conserva sus 3–5 niveles. Solo Web exclusivo usa Vía predefinida. Las demás combinaciones usan `via: "texto"` con `viaText`. Se conserva la representación histórica al leer. El borrador admite niveles incompletos; publicar requiere Vía, al menos un submenú y Opción.
- El asesor inicial opcional no elimina la clave foránea ni cambia permisos. Si se envía uno, debe ser activo y elegible para Soporte. Una entrada sin asignar está disponible en «Sin probar» según permisos; la protección existente que impide al autor probar su propia entrada sigue vigente.
- «Acción requerida» no es obligatoria: se puede publicar o corregir sin marcar ninguna acción o con una acción marcada sin descripción. Soporte puede probar y aprobar una entrada sin checklist; cuando tiene ítems, todos deben quedar marcados como antes. Esto no cambia el mínimo de acciones activas del catálogo.
- Guardar un borrador sigue usando la validación y la transacción habituales, pero evita reescribir rutas, sistemas y acciones si no cambiaron, y omite escrituras cuando ambas listas de referencias están vacías. Cada lectura individual de la entrada conserva la consulta de cabecera y agrupa las doce consultas hijas en una segunda solicitud SQL. Los reportes de varias entradas conservan su estrategia de lectura.
- «Eliminar borrador» en el índice reutiliza el permiso calculado por el servidor, la confirmación y el ETag. No elimina el historial, no manda correo y no borra objetos de inmediato.

## Imágenes privadas

`inlineImage` se admite dentro de texto del perfil privado, no en «Acción requerida» ni en la vista pública. Comparte la validación de identidad y el lector autenticado por `fileId` con las imágenes anteriores. El editor conserva la lectura de imágenes de bloque y de diseños existentes con texto al lado.

En una entrada no guardada, al pegar o escoger una imagen el archivo queda solo en memoria hasta el primer guardado explícito. Ese guardado crea el borrador sin identificadores locales, sube cada imagen con su clave de idempotencia y guarda el documento con los identificadores verificados de almacenamiento. Si falla el segundo paso, el borrador base puede existir, pero el editor conserva la imagen local y no marca el guardado como completo. No se guarda un enlace Blob ni se publica un archivo provisional.

## QA y publicación

### Latencia de guardar borrador

- Línea base de producción del 1 de diciembre de 2026, en Application Insights (una solicitud exitosa por operación): crear borrador 9,865 s; actualizar 8,395 s; subir archivo 4,082 s. Son tiempos de servidor por solicitud, no el tiempo total del clic en el navegador.
- En una prueba controlada de cinco muestras con el controlador simulado, las dos lecturas que rodean el guardado pasaron de 26 a 4 solicitudes y de 812 a 125 ms de mediana. Esa medición no incluye la escritura, la subida de archivos ni la red de producción. Volver a medir allí después de publicar la mejora.

### Recorridos

1. Validar la migración 086 con el ejecutor en una copia desechable de QA. Comprobar que se conservan los sistemas actuales y que el asesor nulo no viola la restricción.
2. Probar las siete combinaciones no vacías de sistemas, filtros sin doble conteo, rutas históricas y manuales y un borrador incompleto. Confirmar ancho y ajuste de rutas en escritorio y móvil.
3. Insertar y pegar antes de guardar, mover con Enter, redimensionar, guardar, volver a abrir y verificar la misma posición. Probar reintento de carga, rechazo de archivo no permitido y ausencia de imágenes privadas en la vista pública.
4. Enviar una entrada «Nuevo» sin asesor y tomarla con una cuenta elegible distinta del autor. Eliminar un borrador desde el índice y comprobar que no se ofrece ni se ejecuta para otra cuenta no autorizada.

### Evidencia de QA aislado

- SQL Server 2019: migración 086 aplicada y reejecutada; un solo registro en el historial de migraciones. Se conservaron las cuatro entradas de la copia de QA, sus estados, versiones, rutas y revisiones.
- La API compilada, conectada a esa copia de SQL, verificó las siete combinaciones de sistemas, los filtros sin duplicados, las rutas antiguas y manuales, publicar sin asesor y tomar la entrada, el borrado autorizado y el rechazo a terceros. Para las imágenes, verificó metadatos reales en SQL, acceso privado, reintento, recarga y protección contra la pérdida accidental al editar desde un cliente anterior. El transporte de objetos fue simulado en memoria.
- En el navegador, con datos sintéticos y el frontend compilado, los tres controles de ruta midieron 198 px a 1280 px y 306 px a 390 px. Se editó una Vía manual en móvil al combinar Web y Admin. El formulario admite desplazamiento horizontal en pantallas estrechas; la barra lateral conserva sus 260 px y los demás módulos no cambian.

Para un futuro despliegue, verificar respaldo y compatibilidad de paquetes antes de aplicar 086, luego validar API antes del frontend. No revertir a un API que desconozca `via_text`, la colección de sistemas o el nodo `inlineImage` tras empezar a escribir ese formato. Preservar las escrituras nuevas y usar un paquete de reversión compatible o deshabilitar el módulo durante la recuperación.

No permitir escrituras de la API anterior entre la migración 086 y la activación de la API nueva: 086 rellena `entry_systems` y la API anterior solo actualiza `entries.system_code`. Una escritura durante esa ventana podría quedar ignorada. Cualquier pausa de escrituras y tareas automáticas requiere autorización independiente. Una vez activa la API nueva, los clientes anteriores pueden seguir guardando borradores Web o Clásico con rutas predefinidas; si un borrador contiene sistemas múltiples, SAG Admin o Vía manual, deben recargar la página antes de editar esa selección.
