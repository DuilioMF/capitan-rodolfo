# Recaudación por WhatsApp — C102

Consulta fija de Duilio: SalCaj con dos LEFT JOIN agregados de MP_OrdenPago (APPROVED) y YPF_PaymentIntention. TotalMV = ISNULL(MP.TotalMP,0)+ISNULL(I.TotalI,0). SQL Server en estación 1, base vinculada al teléfono (Maestros en SiSRL). No admite SQL arbitrario.

- recaudación del 23/12/2026
- recaudación del 01/12/2026 al 23/12/2026 turnos 1 a 3
- recaudación hoy (predeterminado: todos los turnos 00–99, Excel)

Fechas y turnos parametrizados, hasta 31 días y 1000 filas, sin resultados parciales. Los campos de fecha texto se convierten a date estilo 103; los campos fecha tipados conservan BETWEEN. Las fechas/turnos y base vinculada se validan de nuevo antes de exportar. C101 sigue atendiendo stock; C102 habilita recaudación. Actualizar conector y probar consulta real contra Maestros; no dar por comprobada la consulta local hasta que responda.
