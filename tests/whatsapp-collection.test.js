const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const bridge=fs.readFileSync('bridge/capitan_rodolfo_local.ps1','utf8'),worker=fs.readFileSync('bridge/doinglio_sql_queue_worker.ps1','utf8');
const route=bridge.split("'/api/station/collection-report'")[1].split("'/api/station/product-stock'")[0];
test('recaudación: consulta exacta, dos agregados, filtros y parámetros',()=>{
 for(const marker of ["FROM dbo.SalCaj S","FROM dbo.MP_OrdenPago","FROM dbo.YPF_PaymentIntention","WHERE status = 'APPROVED'","ISNULL(MP.TotalMP, 0) + ISNULL(I.TotalI, 0) AS TotalMV","MP.box_date = S.Fecha AND MP.Shift = S.Turno","I.box_date = S.Fecha AND I.Shift = S.Turno","WHERE S.Id_estacion = @Estacion","ORDER BY S.Fecha, S.Turno","@Desde","@Hasta","@TurnoDesde","@TurnoHasta","Get-StationOptions","database_name","$id -ne 1"])assert.ok(route.includes(marker),marker);
 assert.equal((route.match(/LEFT JOIN \(/g)||[]).length,2);
 assert.match(route,/\$records.Count -ge 1000/);
});
test('worker: verifica empresa, fechas y turnos de las filas reales',()=>{
 for(const marker of ['collection_report','/api/station/collection-report','rec.database -ine','rec.fechaDesde -ne','rec.fechaHasta -ne','rec.turnoDesde -ne','rec.turnoHasta -ne','TotalMV'])assert.ok(worker.includes(marker),marker);
});
