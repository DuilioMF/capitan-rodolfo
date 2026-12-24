const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const bridge=fs.readFileSync('bridge/capitan_rodolfo_local.ps1','utf8'),worker=fs.readFileSync('bridge/doinglio_sql_queue_worker.ps1','utf8');
const route=bridge.split("'/api/station/dispatches-detail'")[1].split("'/api/station/today-dispatches'")[0];
test('detalle: TOP cantidad, FECHA exacta, ID_DESPACHO ASC y autorizaciones',()=>{
  for(const marker of ['SELECT TOP (@Cantidad) d.* FROM dbo.Despachos','d.[FECHA]=@Fecha','ORDER BY d.[ID_DESPACHO] ASC','@Station','database_name','Get-StationOptions','Get-SqlColumnExists']) assert.ok(route.includes(marker),marker);
  assert.ok(!route.includes('ULDATE'));assert.ok(route.includes('$limit -gt 100'));
});
test('worker: valida estación, base, fecha, cantidad y filas del resultado',()=>{
  for(const marker of ['dispatches_detail','/api/station/dispatches-detail','detail.database -ine $db','detail.station -ne','detail.fecha -ne','detail.cantidad -ne','columns=@($detail.columns);rows=$records'])assert.ok(worker.includes(marker),marker);
});