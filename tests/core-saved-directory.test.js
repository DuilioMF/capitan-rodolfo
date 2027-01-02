const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const read=p=>fs.readFileSync(p,'utf8');
test('existing installation is retained and not confused with connectivity',()=>{
 const bridge=read('bridge/capitan_rodolfo_local.ps1'),page=read('nucleo.html');
 assert.ok(bridge.includes('$response.linkSaved=$true'));
 assert.ok(bridge.includes('$response.workerVerified=($cached.online'));
 assert.ok(page.includes('if(last.linkSaved)'));
 assert.ok(page.includes('coreForm.hidden=true'));
 assert.ok(page.includes('data.phones'));
});
test('worker enrolls protected per-installation identity before claim and signal',()=>{
 const w=read('bridge/doinglio_sql_queue_worker.ps1');
 assert.ok(w.includes('ConvertFrom-SecureString'));
 assert.ok(w.includes('installation_phone_directory'));
 assert.ok(w.indexOf("action='installation_phone_directory'")<w.indexOf('action="claim"'));
 assert.ok(w.includes("action='station_signal'"));
 assert.ok(w.includes('foreach($key in $script:installationIdentity.Keys)'));
 assert.ok(w.includes('$health.database -ine [string]$saved.database'));
});
