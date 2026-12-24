# C101 — Stock por artículo (depósito y góndola)
Procedimiento suministrado por Duilio:
```sql
EXEC dbo.PA_ESTADISSTOCKAFECHAPORDEPOSITO @Estacion, @Rango, 'PRODUCTOS', @Fecha, '', '', @Ubicacion, 1, 1, 1, 0;
```
Rango construido exclusivamente a partir de código numérico validado: ' BETWEEN 2902 AND 2902'. Fecha dd/MM/yyyy. Ubicación 1 depósito, 2 góndola. Estación y base vinculadas y autorizadas. No SQL libre. Para ambos se invoca una vez por ubicación; no se suman ni inventan cantidades. Excel usa todas las columnas de los result sets y agrega _Ubicacion y _Resultado. Respuesta sin registros no significa stock cero. Fecha omitida: hoy, hora Argentina. Si falta ubicación o código se pide aclaración. Formato texto por defecto; «en Excel» o «resultado en Excel» adjunta datos completos. Nuevo conector C101 requerido. Prueba con SP real pendiente.
