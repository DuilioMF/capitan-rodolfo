const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const core=fs.readFileSync('bridge/doinglio_core_link.ps1','utf8'),bridge=fs.readFileSync('bridge/capitan_rodolfo_local.ps1','utf8'),ui=fs.readFileSync('nucleo.html','utf8');
test('directory uses local identity, protected proof, and matching active database; no fallback to unverified numbers',()=>{
 for(const marker of ['installation_phone_directory','installation_id=[string]$Saved.installation_id','database_name=$Database','station_ids=$selected','Get-DoingLioCoreDirectoryKey','ConvertFrom-SecureString','phone_directory_',"state='unverified';items=@()","state='unlinked';items=@()","state='verified';items=$items"])assert.ok(core.includes(marker),marker);
 const route=bridge.split("'/api/doinglio/status'")[1].split("'/api/doinglio/link'")[0];
 assert.ok(route.includes("Origen no autorizado"));assert.ok(route.includes("Get-DoingLioCoreStatus"));
});
test('Núcleo shows full numbers only when verified and uses safe text content',()=>{
 assert.ok(ui.includes("data?.phonesStatus!=='verified'"));
 assert.ok(ui.includes("last.linked&&last.phonesStatus==='verified'"));
 assert.ok(ui.includes("row.textContent='+'+p.phone"));
 assert.ok(ui.includes("Sin teléfono asociado"));
 assert.ok(ui.includes("no se pudo verificar los teléfonos"));
 assert.ok(!ui.includes("last.linkedPhone"));
});
