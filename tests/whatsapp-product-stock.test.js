const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const bridge=fs.readFileSync('bridge/capitan_rodolfo_local.ps1','utf8'),worker=fs.readFileSync('bridge/doinglio_sql_queue_worker.ps1','utf8');
const route=bridge.split("'/api/station/product-stock'")[1].split("'/api/station/dispatches-detail'")[0];
test('stock: SP exacto, 11 argumentos, fecha y producto parametrizados',()=>{
 assert.match(route,/EXEC dbo\.PA_ESTADISSTOCKAFECHAPORDEPOSITO @Estacion, @Rango, 'PRODUCTOS', @Fecha, '', '', @Ubicacion, 1, 1, 1, 0/);
 assert.match(route,/\$code -notmatch '\^\[0-9\]\{1,10\}\$'/);
 assert.match(route,/' BETWEEN '\+\$code\+' AND '\+\$code/);
 assert.match(route,/ToString\('dd\/MM\/yyyy'/);
 assert.match(route,/\$locArg=if\(\$loc -eq 'gondola'\)\{2\}else\{1\}/);
 assert.match(route,/Get-StationOptions/);assert.match(route,/HAS_PERMS_BY_NAME/);
 assert.match(route,/database_name/);assert.match(route,/\$records.Count -ge 100/);
});
test('worker: acepta stock y verifica resultado SQL exacto antes de devolverlo',()=>{
 for(const marker of ['product_stock','/api/station/product-stock','stock.producto -ne','stock.ubicacion -ne','stock.database -ine','stock.fecha -ne','stock.station -ne'])assert.ok(worker.includes(marker),marker);
});