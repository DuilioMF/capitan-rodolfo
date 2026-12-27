# Intervalos del worker SQL de Capitán Rodolfo

Tarjeta: https://trello.com/c/R0krdym4 — Issue #48.

El instalador `CAPITAN_RODOLFO.bat` actualiza el worker y lo reinicia. El worker crea una sola vez `C:\Sistemas\DoingLio\data\capitan\capitan_rodolfo.ini`, sin modificar credenciales ni `conexion.json`.

```ini
[Connection]
SqlCheckSeconds=60
SupabasePollSeconds=30
RetrySeconds=60
```

Todos los valores son segundos enteros de 1 a 86400. Si faltan o son inválidos, se aplican los predeterminados. Reiniciar el worker para aplicar modificaciones. Cada control SQL verifica estaciones con la base activa; si no hay sesión conectada, intenta restaurar el perfil existente. No se cierra la sesión por tiempo. El worker busca solicitudes de Supabase en el intervalo configurado y espera RetrySeconds ante errores de cola o falta de token; las consultas reales se ejecutan al tomar el pedido. Los controles comparten un proceso síncrono: operaciones en curso y latencia pueden demorar el siguiente control. La señal de estación asociada se envía al completar el control SQL, además de los claims.

Prueba física: ejecutar el instalador; revisar `sql_queue_worker.log` en el mismo directorio del INI, buscar los valores al iniciar y las líneas `Control SQL correcto` y `Consulta a cola Supabase correcta`. Comprobar intervalos y reconexión con SQL/WhatsApp real. No borrar ni mostrar tokens. Esta revisión afecta al worker, no cambia la versión de la interfaz C103.

## C104

SQL control is independent (60 s), Supabase signal and queue polling each 30 s, failures retry after 60 s. A signal uses only a recent confirmed SQL check (max 120 s). Missing token, missing link and API errors are logged explicitly; no fabricated connection. Run installer in both PCs and re-link each real database. Chat written in home reuses the same Realtime endpoint and SQL read tool, with text-only mode requiring no mic. Version C104 identifies this release distinctly.
