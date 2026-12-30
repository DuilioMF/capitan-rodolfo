# Renovar la credencial de DoingLio en Capitán Rodolfo

## Cuándo corresponde

Si Núcleo muestra SQL conectado y una estación visible pero Supabase rechaza la credencial, verificá primero el acceso del conector. El rechazo ocurre antes de comprobar el teléfono. No cambies el perfil SQL, el número ni el identificador de instalación para resolverlo.

## Recuperar o renovar

1. Identificá el proyecto de Supabase usado por el conector y la cuenta Windows que ejecuta el servicio. Comprobá si el responsable conserva la credencial vigente en el gestor de secretos. Si existe, usala solo en el equipo que falla y omití el paso 2.
2. Si no hay una copia vigente, coordiná el cambio con el responsable de todos los conectores que usan el mismo secreto. Generá una clave aleatoria de 32 bytes con un gestor de contraseñas y guardala allí. En Supabase, abrí Edge Functions → Secrets y actualizá únicamente DOINGLIO_SQL_WORKER_TOKEN. La rotación afecta a los demás equipos que usan esa clave. No reemplaces las claves de n8n, de SQL o de administración de Supabase.
3. En cada equipo autorizado, con la misma cuenta Windows del servicio, usá bridge/configurar_cola_sql.ps1 de la versión oficial. Ingresá el valor en el campo protegido del configurador. No lo pongas en comandos, mensajes, archivos de texto, capturas ni GitHub. El configurador lo cifra para el usuario de Windows en la carpeta de datos de Capitán. Conservá la identidad existente.
4. Reiniciá el servicio de cola si está activo y abrí DoingLio con DoingLioInicio.vbs. En Capitán Rodolfo → Núcleo elegí Actualizar estado.

## Comprobaciones

- Pantalla y conector deben coincidir en versión. SQL debe seguir conectado y mostrar las estaciones.
- La acción health de doinglio-sql-queue debe responder con ok verdadero y rol worker desde el conector autorizado. No registres encabezados ni secretos.
- Confirmá que doinglio-core-status devuelve LINKED para la instalación, base y estaciones autorizadas. Verificá el teléfono enmascarado en Núcleo. Una estación detectada por SQL no acredita el vínculo remoto.
- Si la base o la estación no coincide, verificá la asignación original con el administrador. No copies otro identificador ni reasignes permisos automáticamente. Si persiste un rechazo de credencial, revisá proyecto, cuenta Windows y distribución de la clave. Si la rotación interrumpe otros equipos, coordiná la restauración del secreto anterior válido desde el gestor y volvé a verificar cada equipo.
- Registrá fecha, responsable, equipos y resultado sin incluir la clave.

[Documentación oficial de secretos de Supabase](https://supabase.com/docs/guides/functions/secrets)