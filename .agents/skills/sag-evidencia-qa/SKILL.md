---
name: sag-evidencia-qa
description: Evalúa si Portal SAG desplegado en QA puede entregarse a un probador humano o de IA. Revisa manifiesto, aislamiento, integraciones y pruebas funcionales sin efectuar despliegues.
---

# Entrega comprobable a QA

- Compara el plan aprobado con las versiones observadas de web, API, migraciones y perfil. Verifica el destino de API incorporado en la web y el destino SQL real. Una rama o un estado HTTP correcto no demuestran la versión. Marca desconocido cuando falte una observación.
- Verifica que el catálogo autorizado se pueda consultar, que una identidad restringida no reciba filas ajenas y que una revocación sea efectiva. Separa lectura de origen de escrituras operativas. Usa publicaciones aprobadas, proyección mínima, datos de prueba identificables y pruebas de permisos sin intentar escribir en producción.
- Comprueba inventario de funciones y estado por temporizador, almacenamiento privado segregado, lectura histórica, correo capturado sin salida a clientes y ausencia de efectos externos. Verifica con registros sintéticos autorizados y reconciliación por ejecución. Si no se autorizan operaciones, solicita evidencia existente y marca lo pendiente.
- Evalúa los criterios con el perfil acordado. La vista de catálogo no acredita guardado ni activación. Para la plantilla del curso usa el verificador local si está disponible. No rellenes campos por inferencia. Si cambia el despliegue o la configuración, invalida la evidencia anterior.
- Entrega una tabla de comprobación, resultado, ID sanitizado y responsable. Bloquea la entrega si falla un requisito o falta evidencia. Detalla qué puede probar el siguiente agente, dónde debe detenerse y cómo registrar el fallo sin información sensible. La autorización de producción es independiente.
