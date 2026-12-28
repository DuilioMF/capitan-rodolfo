param(
 [string]$DataRoot = "C:\Sistemas\DoingLio\data\capitan",
 [string]$QueueUrl = "https://pddsehshgfynpmibjqhj.supabase.co/functions/v1/doinglio-sql-queue"
)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot 'doinglio_core_link.ps1')
if(-not $PSBoundParameters.ContainsKey('DataRoot')){$DataRoot=Resolve-CapitanDataRoot $DataRoot $PSScriptRoot}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if(-not (Test-Path $DataRoot)){New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null}
$tokenPath = Join-Path $DataRoot "sql_queue_token.dat"
$logPath = Join-Path $DataRoot "sql_queue_worker.log"
$script:route=$null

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
function Api([string]$token,[hashtable]$body){
  if($body.action -in @('claim','complete','station_signal')){
    if($null -eq $script:route){throw 'No hay instalacion SQL verificada.'}
    $body.installation_id=$script:route.installation_id
    $body.database_name=$script:route.database_name
    $body.read_key=$script:route.read_key
  }
  $json = ConvertTo-Json $body -Depth 7 -Compress
  return Invoke-RestMethod -Uri $QueueUrl -Method POST -Headers @{"x-doinglio-token"=$token} -Body $json -ContentType "application/json" -TimeoutSec 15
}
function Local-Bridge([switch]$Reconnect,[string]$ExpectedDatabase="") {
  # Preferir el conector conectado más nuevo si conviven versiones antiguas.
  $best="";$bestVersion=-1;$candidate="";$candidateVersion=-1
  foreach($p in @(8787,8797,18787,27877,37877,48787,57877)){
    try {
      $health=Invoke-RestMethod -Uri ("http://127.0.0.1:"+$p+"/health") -TimeoutSec 1
      if(-not $health.ok){continue}
      $v=0;[int]::TryParse([string]$health.version,[ref]$v)|Out-Null
      if($health.connected -and (-not $ExpectedDatabase -or [string]$health.database -ieq $ExpectedDatabase)){if($v -gt $bestVersion){$best="http://127.0.0.1:$p";$bestVersion=$v}}elseif($health.profileSaved -and $v -gt $candidateVersion){$candidate="http://127.0.0.1:$p";$candidateVersion=$v}
    } catch {}
  }
  if(-not $best -and $Reconnect -and $candidate){
    try {
      $restore=Invoke-RestMethod -Uri ($candidate+'/api/reconnect-saved') -Method POST -ContentType 'application/json' -Body '{}' -TimeoutSec 30
      if($restore.restored -and $restore.database -and (-not $ExpectedDatabase -or [string]$restore.database -ieq $ExpectedDatabase)){$best=$candidate;Log 'Conexión SQL restaurada con perfil guardado.'}
    }catch{Log 'No se pudo restaurar SQL.'}
  }
  return $best
}
function Read-WorkerIntervals([string]$path) {
  $defaults=@{SqlCheckSeconds=60;SupabasePollSeconds=30;RetrySeconds=60}
  $values=$defaults.Clone()
  try{
    if(-not (Test-Path -LiteralPath $path)){
      @('; Intervalos en segundos. Reiniciar worker para aplicar cambios.','[Connection]','SqlCheckSeconds=60','SupabasePollSeconds=30','RetrySeconds=60') | Set-Content -LiteralPath $path -Encoding UTF8
    }
    $section=''
    foreach($line in (Get-Content -LiteralPath $path)){
      $s=([string]$line).Trim()
      if($s -match '^\[([^\]]+)\]$'){$section=$Matches[1];continue}
      if($section -ne 'Connection' -or $s -notmatch '^([A-Za-z]+)\s*=\s*([^;#]+)'){continue}
      $key=$Matches[1];$raw=$Matches[2].Trim()
      if(-not $defaults.ContainsKey($key)){continue}
      $n=0
      if([int]::TryParse($raw,[ref]$n) -and $n -ge 1 -and $n -le 86400){$values[$key]=$n}
      else{$values[$key]=$defaults[$key];Log ("Intervalo INI no válido: "+$key)}
    }
  }catch{Log 'No se pudo leer el INI; se usan intervalos predeterminados.'}
  return $values
}
function Get-SafeApiError($record) {
  $status='';$code=''
  try{if($record.Exception.Response){$status=[string][int]$record.Exception.Response.StatusCode}}catch{}
  try{$j=$record.ErrorDetails.Message|ConvertFrom-Json;if([string]$j.error -match '^[A-Z_0-9]{1,80}$'){$code=[string]$j.error}}catch{}
  return ("HTTP "+$(if($status){$status}else{'sin respuesta'})+$(if($code){" / "+$code}else{''}))
}
function Check-CapitanSql {
  $script:route=$null
  try {
    $linkPath=Join-Path $DataRoot 'doinglio_core_link.json'
    if(-not (Test-Path -LiteralPath $linkPath)){Log 'Instalacion sin vinculo; abrir Nucleo > Conexion de nucleos.';return $false}
    $link=Get-Content -LiteralPath $linkPath -Raw|ConvertFrom-Json
    if($link.linked -ne $true -or -not $link.installation_id -or -not $link.database){Log 'Vinculo SQL incompleto.';return $false}
    $local=Local-Bridge -Reconnect -ExpectedDatabase ([string]$link.database)
    if(-not $local){Log 'Base SQL vinculada no disponible.';return $false}
    $state=Invoke-RestMethod -Uri ($local+'/api/station/ids') -TimeoutSec 20
    if(-not $state.connected -or [string]$state.database -ine [string]$link.database){Log 'Base SQL distinta o no conectada.';return $false}
    $stations=@($link.stations|ForEach-Object{[int]$_}|Where-Object{$state.stations -contains $_}|Sort-Object -Unique)
    if(-not $stations.Count){Log 'Ninguna estacion vinculada encontrada en SQL.';return $false}
    $key=Get-DoingLioCoreDirectoryKey -Root $DataRoot -InstallationId ([string]$link.installation_id)
    $script:route=@{installation_id=[string]$link.installation_id;database_name=[string]$state.database;read_key=$key;phone=[string]$link.phone;stations=$stations;stationOneName=[string]$state.stationOneName;verifiedAt=[datetime]::UtcNow}
    return $true
  } catch {$script:route=$null;Log ('Fallo control SQL: '+(Get-SafeApiError $_));return $false}
}
function Send-CapitanSignal([string]$token) {
  if([string]::IsNullOrWhiteSpace($token)){Log 'Falta sql_queue_token.dat o no se puede descifrar.';return $false}
  if($null -eq $script:route){Log 'Supabase sin envio: SQL/vinculo no verificado.';return $false}
  # No anunciar una comprobacion SQL demasiado antigua como si fuera una nueva.
  if(([datetime]::UtcNow-$script:route.verifiedAt).TotalSeconds -gt [math]::Min(120,$intervals.SqlCheckSeconds+5)){Log 'Control SQL vencido; sin señal.';return $false}
  try {
    $directory=Api $token @{action='installation_phone_directory';installation_id=$script:route.installation_id;phone=$script:route.phone;database_name=$script:route.database_name;station_ids=@($script:route.stations);read_key=$script:route.read_key}
    if(-not $directory.ok){Log 'Supabase rechazo la credencial de instalacion.';return $false}
    foreach($station in @($script:route.stations)){
      $label=if($station -eq 1){[string]$script:route.stationOneName}else{''}
      $signal=Api $token @{action='station_signal';station_id=$station;station_name=$label}
      if(-not $signal.ok){Log 'Supabase no confirmo station_signal.';return $false}
    }
    try{
      $receipt=@{ticks=[datetime]::UtcNow.Ticks;id=$script:route.installation_id;db=$script:route.database_name;stations=@($script:route.stations)}
      [IO.File]::WriteAllText((Join-Path $DataRoot 'station_signal.json'),($receipt|ConvertTo-Json -Compress),[Text.Encoding]::UTF8)
    }catch{Log 'No se pudo guardar confirmacion local de la estacion.'}
    Log ('Senal Supabase confirmada: '+$script:route.database_name)
    return $true
  } catch {Log ('Envio Supabase rechazado: '+(Get-SafeApiError $_));return $false}
}
function Set-Count($value) {
  if($null -eq $value){return 0}
  if($value -is [array]){return $value.Count}
  if($value.PSObject.Properties.Name -contains "rows"){return @($value.rows).Count}
  if($value.PSObject.Properties.Name -contains "resultSets"){return @($value.resultSets).Count}
  return 0
}
$intervals=Read-WorkerIntervals (Join-Path $DataRoot "capitan_rodolfo.ini")
Log ("Worker iniciado (consulta saliente Supabase; SQL no expuesto). INI: SQL="+$intervals.SqlCheckSeconds+"s; Supabase="+$intervals.SupabasePollSeconds+"s; reintentos="+$intervals.RetrySeconds+"s")
$nextSql=[datetime]::MinValue
$nextClaim=[datetime]::MinValue
try {
  while($true){
    $token=Read-Token
    if([datetime]::UtcNow -ge $nextSql){
      $sqlOk=Check-CapitanSql
      if($sqlOk){Log 'Control SQL correcto.'}
      $delay=if($sqlOk){$intervals.SqlCheckSeconds}else{$intervals.RetrySeconds}
      $nextSql=[datetime]::UtcNow.AddSeconds($delay)
    }
    if([datetime]::UtcNow -lt $nextClaim){
      $nextWake=if($nextSql -lt $nextClaim){$nextSql}else{$nextClaim}
      $wait=[math]::Max(1,[int][math]::Ceiling(($nextWake-[datetime]::UtcNow).TotalSeconds))
      Start-Sleep -Seconds $wait;continue
    }
    if(-not (Send-CapitanSignal $token)){
      $nextClaim=[datetime]::UtcNow.AddSeconds($intervals.RetrySeconds);continue
    }
    try {
      $nextClaim=[datetime]::UtcNow.AddSeconds($intervals.SupabasePollSeconds)
      $response=Api $token @{action="claim"}
      if(-not $response.ok){throw 'La cola no confirmó el claim.'}
      Log 'Consulta a cola Supabase correcta.'
      $job=$response.job
      if($null -eq $job){continue}
      if([string]$job.intent -notin @("station_circuit","latest_dispatch","today_dispatches","dispatches_detail","product_stock","collection_report") -or [int]$job.idEstacion -le 0){
        Api $token @{action="complete";id=$job.id;ok=$false;reply_text="Operación no permitida."} | Out-Null
        continue
      }
      if([string]$job.installation_id -ne [string]$script:route.installation_id -or [string]$job.database_name -ine [string]$script:route.database_name){Log "Pedido fuera de instalacion; rechazado localmente.";continue}
      $base=Local-Bridge -ExpectedDatabase ([string]$script:route.database_name)
      if(-not $base){
        Api $token @{action="complete";id=$job.id;ok=$false;reply_text="El conector local no está disponible. Revisá Núcleo → Datos."} | Out-Null
        continue
      }
      try {
        $payload=@{idEstacion=[int]$job.idEstacion} | ConvertTo-Json -Compress
        if([string]$job.intent -eq "collection_report"){
          $from=[string]$job.fechaDesde;$to=[string]$job.fechaHasta;$db=[string]$job.database_name;$s1=0;$s2=0
          if([int]$job.idEstacion -ne 1 -or $from -notmatch '^\d{4}-\d{2}-\d{2}$' -or $to -notmatch '^\d{4}-\d{2}-\d{2}$' -or -not $db -or
             -not [int]::TryParse([string]$job.turnoDesde,[ref]$s1) -or -not [int]::TryParse([string]$job.turnoHasta,[ref]$s2) -or $s1 -lt 0 -or $s2 -gt 99 -or $s1 -gt $s2){throw "Parametros de recaudacion invalidos"}
          $body=@{idEstacion=[int]$job.idEstacion;fechaDesde=$from;fechaHasta=$to;turnoDesde=$s1;turnoHasta=$s2;database_name=$db}|ConvertTo-Json -Compress
          $rec=Invoke-RestMethod -Uri ($base+"/api/station/collection-report") -Method POST -Body $body -ContentType "application/json" -TimeoutSec 65
          if(-not $rec.connected -or [int]$rec.station -ne 1 -or [string]$rec.database -ine $db -or [string]$rec.fechaDesde -ne $from -or [string]$rec.fechaHasta -ne $to -or
             [int]$rec.turnoDesde -ne $s1 -or [int]$rec.turnoHasta -ne $s2 -or [string]$rec.source -ne 'dbo.SalCaj+MP_OrdenPago+YPF_PaymentIntention' -or [int]$rec.count -gt 1000){throw "SQL no confirmo los parametros de recaudacion"}
          $records=@($rec.rows|Where-Object {$null -ne $_})
          $expected=@('Fecha','Turno','DeclaraEfe','DeclaraChe','DeclaraDol','DeclaraTar','Vales','ContraVale','TotalMV')
          if($records.Count -ne [int]$rec.count -or ((@($rec.columns) -join '|') -cne ($expected -join '|'))){throw "SQL no devolvio las filas verificadas de recaudacion"}
          $reply="Recaudacion del $from al $to, turnos $s1 a $s2, estacion 1: $($records.Count) registros SQL."
          if($records.Count -eq 0){$reply+=" No hay registros para el periodo."}
          elseif([string]$job.format -eq 'xlsx'){$reply+=" Detalle en Excel."}
          else{
            foreach($row in $records){
              $parts=@()
              foreach($key in $expected){if($null -ne $row.$key){$parts+=("$key="+[string]$row.$key)}}
              $reply+=[Environment]::NewLine+($parts -join ' | ')
              if($reply.Length -gt 2800){$reply=$reply.Substring(0,2800)+"... Pedi en Excel para ver todos los datos.";break}
            }
          }
          $meta=@{idEstacion=1;fechaDesde=$from;fechaHasta=$to;turnoDesde=$s1;turnoHasta=$s2;database_name=$db;format=[string]$job.format;row_count=$records.Count;source='dbo.SalCaj+MP_OrdenPago+YPF_PaymentIntention';columns=@($rec.columns);rows=$records}
          Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=$meta}|Out-Null
          Log ("Recaudacion consultada: "+$job.id)
          continue
        }
        if([string]$job.intent -eq "product_stock"){
          $product=[string]$job.producto;$date=[string]$job.fecha;$location=[string]$job.ubicacion;$db=[string]$job.database_name
          if($product -notmatch '^[0-9]{1,10}$' -or $date -notmatch '^\d{4}-\d{2}-\d{2}$' -or $location -notin @('gondola','deposito','ambos') -or -not $db){throw "Parametros de stock invalidos"}
          $body=@{idEstacion=[int]$job.idEstacion;fecha=$date;producto=$product;ubicacion=$location;database_name=$db}|ConvertTo-Json -Compress
          $stock=Invoke-RestMethod -Uri ($base+"/api/station/product-stock") -Method POST -Body $body -ContentType "application/json" -TimeoutSec 65
          if(-not $stock.connected -or [int]$stock.station -ne [int]$job.idEstacion -or [string]$stock.database -ine $db -or
             [string]$stock.fecha -ne $date -or [string]$stock.producto -ne $product -or [string]$stock.ubicacion -ne $location -or
             [string]$stock.source -ne 'dbo.PA_ESTADISSTOCKAFECHAPORDEPOSITO' -or [int]$stock.count -gt 100){throw "SQL no confirmo los parametros de stock"}
          $records=@($stock.rows | Where-Object {$null -ne $_})
          if($records.Count -ne [int]$stock.count -or @($stock.columns).Count -lt 3){throw "SQL no devolvio el stock verificable"}
          $reply="Stock producto $product al $date - $location (estacion $($job.idEstacion)): "
          if($records.Count -eq 0){$reply+="El procedimiento no devolvio registros."}
          elseif([string]$job.format -eq 'xlsx'){$reply+="$($records.Count) registros SQL; detalle en Excel."}
          else{
            $reply+="$($records.Count) registros SQL."
            foreach($record in $records){
              $parts=@()
              foreach($key in @($stock.columns)){
                if($null -ne $record.$key){$parts+=("$key="+[string]$record.$key)}
              }
              $reply+=[Environment]::NewLine+($parts -join ' | ')
              if($reply.Length -gt 2800){$reply=$reply.Substring(0,2800)+"... Pedime en Excel para ver todos los campos.";break}
            }
          }
          $meta=@{idEstacion=[int]$job.idEstacion;fecha=$date;producto=$product;ubicacion=$location;database_name=$db;format=[string]$job.format;row_count=$records.Count;source='dbo.PA_ESTADISSTOCKAFECHAPORDEPOSITO';columns=@($stock.columns);rows=$records}
          Api $token @{action="complete";id=$job.id;ok=$true;reply_text=$reply;summary=$meta}|Out-Null
          Log ("Stock de producto consultado: "+$job.id)
          continue
        }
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
          $body=@{idEstacion=[int]$job.idEstacion;fecha=$date}|ConvertTo-Json -Compress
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
      Log ("Error de conexion con cola: "+(Get-SafeApiError $_)+". Nuevo intento posterior.")
      $nextClaim=[datetime]::UtcNow.AddSeconds($intervals.RetrySeconds)
    }
  }
} finally {if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()}
