# C100 – Despachos por WhatsApp y Excel
Issue: https://github.com/DuilioMF/capitan-rodolfo/issues/41
Tarjeta: https://trello.com/c/PezTw7Yh

La nueva ruta local `POST /api/station/dispatches-detail` valida la base vinculada y estación, cantidad 1–100 y fecha ISO opcional. Usa `SELECT TOP (@Cantidad) d.* FROM dbo.Despachos d WHERE [columna estación]=@Station [AND d.FECHA=@Fecha] ORDER BY d.ID_DESPACHO ASC`. No usa ULDATE. No admite SQL libre; parámetros tipados según el tipo real de FECHA. Para fechas de texto se usa dd-MM-yyyy, para fechas SQL se usa Date. Las rutas originales siguen intactas.

El trabajador devuelve columnas y filas de SQL, conservando fecha, cantidad y base; el servidor rechaza resultados incoherentes. DoingLio entrega XLSX nativo en n8n cuando se solicita Excel; los mensajes sin archivo mantienen el flujo textual. Resultado vacío se notifica como texto. Para consultar 10 despachos de la fecha, escribir «Dame los 10 despachos del 23-12-2026 en Excel». Si SQL tarda, escribir «resultado». 

Instalación: actualizar el conector desde Núcleo/Datos con CAPITAN_RODOLFO.bat; no borrar perfil ni token. No confundir despliegue web con servicio local actualizado. Requiere prueba SQL real en la base autorizada, comparación del archivo, aceptación Meta. No cerrar issue antes de esa prueba.
