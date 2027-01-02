param(
 [string]$DataRoot = "C:\Sistemas\DoingLio\data\capitan",
 [string]$QueueUrl = "https://pddsehshgfynpmibjqhj.supabase.co/functions/v1/doinglio-sql-queue"
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if(-not (Test-Path $DataRoot)){New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null}
$tokenPath = Join-Path $DataRoot "sql_queue_token.dat"
$logPath = Join-Path $DataRoot "sql_queue_worker.log"
$mutex = New-Object System.Threading.Mutex($false,"Local\DoingLioCapitanSqlQueueWorker")
$locked = $false
try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
if(-not $locked) { exit 0 }
function Log([string]$event){
  try {
    if ((Test-Path $logPath) -and (Get-Item $logPath).Length -gt 1048576) { Move-Item $logPath "$logPath.old" -Force }
    Add-Content -Path $logPath -Value ("["+(Get-Date).ToString("s")+"] "+$event)
  } catch {}
}
function Read-Token {
  if(-not (Test-Path $tokenPath)){return ""}
  try {
    $secure = ConvertTo-SecureString ((Get-Content $tokenPath -Raw).Trim())
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}
    finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
  } catch {return ""}
}

function Read-Installation {
  $path=Join-Path $DataRoot 'doinglio_core_link.json'
  if(-not (Test-Path $path)){return $null}
  $saved=Get-Content -LiteralPath $path -Raw|ConvertFrom-Json
  $guid=[guid]::Empty
  if($saved.linked -ne $true -or -not [guid]::TryParse([string]$saved.installation_id,[ref]$guid) -or $guid -eq [guid]::Empty -or [string]$saved.phone -notmatch '^\d{9,15}$' -or -not [string]$saved.database){return $null}
  return $saved
}
function Read-InstallationProof($id) {
  $path=Join-Path $DataRoot ('doinglio_installation_'+$id+'.dat')
  if(-not (Test-Path $path)){
    $bytes=New-Object byte[] 32
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
    $proof=([BitConverter]::ToString($bytes)).Replace('-','').ToLowerInvariant()
    $encoded=ConvertTo-SecureString $proof -AsPlainText -Force|ConvertFrom-SecureString
    [IO.File]::WriteAllText($path,$encoded)
  }
  $secure=ConvertTo-SecureString ((Get-Content -LiteralPath $path -Raw).Trim())
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try{return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}
  finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
}
function Save-Directory($id,$directory,[bool]$online) {
  $path=Join-Path $DataRoot ('doinglio_directory_'+$id+'.dat')
  $value=@{installation_id=$id;database=$directory.database_name;phones=@($directory.phones);checked_at=[DateTime]::UtcNow.ToString('o');online=$online}
  $encoded=ConvertTo-SecureString ($value|ConvertTo-Json -Depth 7 -Compress) -AsPlainText -Force|ConvertFrom-SecureString
  $tmp=$path+'.new'
  [IO.File]::WriteAllText($tmp,$encoded)
  if(Test-Path $path){[IO.File]::Replace($tmp,$path,$null)}else{[IO.File]::Move($tmp,$path)}
}
function Api([string]$token,[hashtable]$body){
  if($body.action -in @('claim','complete','station_signal')){
    if($null -eq $script:installationIdentity){throw 'Installation identity not established'}
    foreach($key in $script:installationIdentity.Keys){$body[$key]=$script:installationIdentity[$key]}
  }
  $json = ConvertTo-Json $body -Depth 7 -Compress
  return Invoke-RestMethod -Uri $QueueUrl -Method POST -Headers @{"x-doinglio-token"=$token} -Body $json -ContentType "application/json" -TimeoutSec 15
}
function Local-Bridge {
  # Preferir el conector conectado más nuevo si conviven versiones antiguas.
  $best="";$bestVersion=-1
  foreach($p in @(8787,8797,18787,27877,37877,48787,57877)){
    try {
      $health=Invoke-RestMethod -Uri ("http://127.0.0.1:"+$p+"/health") -TimeoutSec 1
      if(-not $health.ok -or -not $health.connected){continue}
      $v=0;[int]::TryParse([string]$health.version,[ref]$v)|Out-Null
      if($v -gt $bestVersion){$best="http://127.0.0.1:$p";$bestVersion=$v}
    } catch {}
  }
  return $best
}
function Set-Count($value) {
  if($null -eq $value){return 0}
  if($value -is [array]){return $value.Count}
  if($value.PSObject.Properties.Name -contains "rows"){return @($value.rows).Count}
  if($value.PSObject.Properties.Name -contains "resultSets"){return @($value.resultSets).Count}
  return 0
}
Log "Worker iniciado (consulta saliente Supabase; SQL no expuesto)"
try {
  while($true){
    $token=Read-Token
    if([string]::IsNullOrWhiteSpace($token)){Start-Sleep -Seconds 30;continue}
    try {
      $saved=Read-Installation
      if($null -eq $saved){Start-Sleep -Seconds 30;continue}
      $base=Local-Bridge
      if(-not $base){Start-Sleep -Seconds 30;continue}
      $health=Invoke-RestMethod -Uri ($base+'/health') -TimeoutSec 4
      if(-not $health.connected -or [string]$health.database -ine [string]$saved.database){Start-Sleep -Seconds 30;continue}
      $proof=Read-InstallationProof ([string]$saved.installation_id)
      $script:installationIdentity=@{installation_id=[string]$saved.installation_id;database_name=[string]$saved.database;read_key=$proof}
      $directory=Api $token @{action='installation_phone_directory';installation_id=[string]$saved.installation_id;database_name=[string]$saved.database;phone=[string]$saved.phone;station_ids=@($saved.stations);read_key=$proof}
      if($directory.ok -ne $true -or [string]$directory.database_name -ine [string]$saved.database){throw 'Directory not verified'}
      Save-Directory ([string]$saved.installation_id) $directory $false
      $local=Invoke-RestMethod -Uri ($base+'/api/doinglio/status') -TimeoutSec 8
      if(-not $local.sqlConnected -or [string]$local.database -ine [string]$saved.database){throw 'SQL identity mismatch'}
      $stations=@($directory.station_ids | Where-Object { @($local.stations) -contains [int]$_ })
      if(-not $stations.Count){throw 'No authorized SQL stations'}
      foreach($station in $stations){$signal=Api $token @{action='station_signal';station_id=[int]$station};if($signal.ok -ne $true){throw 'Station signal rejected'}}
      Save-Directory ([string]$saved.installation_id) $directory $true
      $response=Api $token @{action="claim"}
      $job=$response.job
      if($null -eq $job){Start-Sleep -Seconds 30;continue}
      if([string]$job.intent -notin @("station_circuit","latest_dispatch","today_dispatches","dispatches_detail") -or [int]$job.idEstacion -le 0 -or $stations -notcontains [int]$job.idEstacion -or [string]$job.database_name -ine [string]$saved.database){
        Api $token @{action="complete";id=$job.id;ok=$false;reply_text="Operación no permitida."} | Out-Null
        continue
      }
      if(-not $base){
        Api $token @{action="complete";id=$job.id;ok=$false;reply_text="El conector local no está disponible. Revisá Núcleo → Datos."} | Out-Null
        continue
      }
      try {
        $payload=@{idEstacion=[int]$job.idEstacion;database_name=[string]$saved.database} | ConvertTo-Json -Compress
        if([string]$job.intent -eq "dispatches_detail"){
          $limit=0;$date=[string]$job.fecha;$db=[string]$job.database_name
          if(-not [int]::TryParse([string]$job.cantidad,[ref]$limit) -or $limit -lt 1 -or $limit -gt 100 -or
             ($date -and $date -notmatch '^\d{4}-\d{2}-\d{2}$') -or -not $db){throw "Parametros invalidos"}
          $body=@{idEstacion=[int]$job.idEstacion;fecha=$date;cantidad=$limit;database_name=$db}|ConvertTo-Json -Compress
          $detail=Invoke-RestMethod -Uri ($base+"/api/station/dispatches-detail") -Method POST -Body $body -ContentType "application/json" -TimeoutSec 55
          if(-not $detail.connected -or [int]$detail.station -ne [int]$job.idEstacion -or
             [string]$detail.database -ine $db -or [string]$detail.fecha -ne $date -or [int]$detail.cantidad -ne $limit -or
             [string]$detail.source -ne 'dbo.Despachos.FECHA' -or [int]$detail.count -gt $limit){throw "SQL no confirmo los parametros"}
          $records=@($detail.rows | Where-Object {$null -ne $_})
          if($records.Count -ne [int]$detail.count -or @($detail.columns).Count -lt 1){throw "SQL no devolvio las filas verificadas"}
          $period=if($date){" del $date"}else{""}
          $reply="Capitan Rodolfo: estacion $($job.idEstacion). $($records.Count) de $limit despachos solicitados$period, ordenados por ID_DESPACHO ASC."
          if([string]$job.format -ne 'xlsx'){
            foreach($d in $records){
              $parts=@()
              foreach($key in @('ID_DESPACHO','FECHA','ULTIME','LITROS','PESOS')){
                if($null -ne $d.$key){$parts+=("$key="+[string]$d.$key)}
              }
              $reply+=[Environment]::NewLine+($parts -join ' | ')
              if($reply.Length -gt 2800){$reply=$reply.Substring(0,2800)+"... Pedime el Excel para ver todos los campos.";break}
            }
          }
          $meta=@{idEstacion=[int]$job.idEstacion;fecha=$date;cantidad=$limit;database_name=$db;format=[string]$job.format;dispatches=$records.Count;source='dbo.Despachos.FECHA';columns=@($detail.columns);rows=$records}
          Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=$meta}|Out-Null
          Log ("Detalle de despachos consultado: "+$job.id)
          continue
        }
        if([string]$job.intent -eq "today_dispatches"){
          $date=[string]$job.fecha
          if($date -notmatch '^\d{4}-\d{2}-\d{2}$'){throw "La fecha del pedido no es valida"}
          $body=@{idEstacion=[int]$job.idEstacion;fecha=$date;database_name=[string]$saved.database}|ConvertTo-Json -Compress
          $daily=Invoke-RestMethod -Uri ($base+"/api/station/today-dispatches") -Method POST -Body $body -ContentType "application/json" -TimeoutSec 55
          if(-not $daily.connected -or [string]$daily.fecha -ne $date){throw "SQL no confirmo fecha y conexion"}
          $count=[long]$daily.total
          $reply="Capitán Rodolfo: estación $($job.idEstacion), fecha $date. $count despachos registrados en SQL Server."
          if($count -gt 0){
            $rows=New-Object System.Collections.Generic.List[string]
            foreach($d in @($daily.lastFive)){
              if($null -eq $d){continue}
              $parts=New-Object System.Collections.Generic.List[string]
              if($null -ne $d.IdSale){$parts.Add("venta "+[string]$d.IdSale)}
              if($null -ne $d.ID_DESPACHO){$parts.Add("despacho "+[string]$d.ID_DESPACHO)}
              if($null -ne $d.ULTIME){$parts.Add("hora "+[string]$d.ULTIME)}
              if($null -ne $d.LITROS){$parts.Add("litros "+[string]$d.LITROS)}
              if($null -ne $d.PESOS){$parts.Add("importe "+[string]$d.PESOS)}
              if($parts.Count){$rows.Add($parts -join ', ')}
            }
            if($rows.Count){$reply+=" Últimos "+$rows.Count+" registros: "+($rows -join '; ')+'.'}
          }
          $meta=@{idEstacion=[int]$job.idEstacion;fecha=$date;dispatches=$count;source="dbo.Despachos"}
          Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=$meta}|Out-Null
          Log ("Despachos por fecha consultados: "+$job.id)
          continue
        }
        if([string]$job.intent -eq "latest_dispatch"){
          # Misma respuesta del circuito que consume la ventana Carga.
          # La ruta local autoriza la estación y verifica fecha y base guardada.
          $circuit=Invoke-RestMethod -Uri ($base+"/api/station/circuit") -Method POST -Body $payload -ContentType "application/json" -TimeoutSec 55
          if(-not $circuit.connected -or -not $circuit.verified -or
             [int]$circuit.station -ne [int]$job.idEstacion -or
             [string]::IsNullOrWhiteSpace([string]$circuit.fecha) -or
             [string]$circuit.source -notin @("sp","lectura_tablas")){
            throw "El circuito de la pagina no verifico estacion, fecha y origen."
          }
          if($null -eq $circuit.dispatches -or $null -eq $circuit.dispatches.rows -or $circuit.dispatches.truncated){
            throw "El circuito de la pagina no devolvio despachos verificables completos."
          }
          $records=@($circuit.dispatches.rows | Where-Object {$null -ne $_})
          foreach($row in $records){
            if([int]$row.IdEstacion -ne [int]$job.idEstacion -or
               -not ([string]$row.FechaDespacho).StartsWith([string]$circuit.fecha)){
              throw "La carga no coincide con fecha y estacion."
            }
          }
          $reply="Capitan Rodolfo - estacion $($job.idEstacion), fecha $($circuit.fecha). "
          if($records.Count -eq 0){
            $reply+="No hay despachos registrados en la fecha que muestra Capitan."
          } else {
            # Ordenar los registros efectivamente mostrados en Carga, sin segunda consulta.
            $last=@($records | Sort-Object -Property @{Expression={([string]$_.FechaDespacho)};Descending=$true},
              @{Expression={([string]$_.Hora)};Descending=$true},
              @{Expression={try{[long]$_.IdSale}catch{0}};Descending=$true} | Select-Object -First 1)[0]
            $parts=New-Object System.Collections.Generic.List[string]
            $parts.Add("fecha "+[string]$last.FechaDespacho)
            if($last.Hora){$parts.Add("hora "+[string]$last.Hora)}
            if($null -ne $last.IdSale){$parts.Add("venta "+[string]$last.IdSale)}
            if($null -ne $last.IdDespacho){$parts.Add("despacho "+[string]$last.IdDespacho)}
            if($null -ne $last.Cara){$parts.Add("cara "+[string]$last.Cara)}
            if($null -ne $last.Litros){$parts.Add("litros "+[string]$last.Litros)}
            if($null -ne $last.Pesos){$parts.Add("importe "+[string]$last.Pesos)}
            if($null -ne $last.EstadoVta){$parts.Add("estado "+[string]$last.EstadoVta)}
            $reply+="Ultimo despacho de los "+$records.Count+" cargados en la pagina: "+($parts -join ", ")+"."
          }
          Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=@{
            idEstacion=[int]$job.idEstacion;fecha=[string]$circuit.fecha;source=[string]$circuit.source
          }} | Out-Null
          Log ("Ultimo despacho del circuito compartido: "+$job.id)
          continue
        }
        $result=Invoke-RestMethod -Uri ($base+"/api/station/circuit") -Method POST -Body $payload -ContentType "application/json" -TimeoutSec 50
        if(-not $result.connected){throw "SQL no confirmó conexión"}
        $tc=Set-Count $result.tanks
        $hc=Set-Count $result.hoses
        $dc=Set-Count $result.dispatches
        $rc=Set-Count $result.receipts
        $summary=@{idEstacion=[int]$job.idEstacion;tanks=$tc;hoses=$hc;dispatches=$dc;receipts=$rc;source=[string]$result.source}
        $reply="Capitán Rodolfo - estación $($job.idEstacion): tanques $tc, mangueras $hc, despachos $dc, comprobantes $rc. Datos obtenidos de SQL Server."
        Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=$summary} | Out-Null
        Log ("Consulta completada: "+$job.id)
      } catch {
        # Guardar diagnostico en la PC, sin enviar detalles internos por WhatsApp.
        $httpStatus=""
        try {if($null -ne $_.Exception.Response){$httpStatus=[string][int]$_.Exception.Response.StatusCode}}catch{}
        $errorType=[string]$_.Exception.GetType().Name
        $safeDetail=([string]$_.Exception.Message -replace '(?i)(password|token|authorization|secret|key)\s*[:=]\s*[^\s,;}]+','$1=[REDACTED]')
        if($safeDetail.Length -gt 500){$safeDetail=$safeDetail.Substring(0,500)}
        Log ("Consulta fallida: "+$job.id+"; intent="+$job.intent+"; station="+$job.idEstacion+"; bridge="+$base+"; http="+$httpStatus+"; type="+$errorType+"; detail="+$safeDetail)
        $reply=if($httpStatus){"La consulta SQL fallo (HTTP "+$httpStatus+"). Revisá Núcleo - Datos."}else{"La consulta SQL fallo. Revisá Núcleo - Datos."}
        try{Api $token @{action="complete";id=$job.id;ok=$false;reply_text=$reply} | Out-Null}catch{Log ("No se pudo registrar fallo en la cola: "+$job.id)}
      }
    } catch {
      Log "Error de conexión con la cola. Nuevo intento posterior."
      Start-Sleep -Seconds 20
    }
  }
} finally {if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()}
