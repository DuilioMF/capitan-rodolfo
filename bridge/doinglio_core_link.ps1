# Conexion de Nucleos v1: token del trabajador protegido en esta PC.
# Nunca envia credenciales SQL ni expone tokens al navegador.
function Get-DoingLioCoreWorkerToken {
  param([string]$Root)
  $path=Join-Path $Root 'sql_queue_token.dat'
  if(-not (Test-Path $path)){throw 'El servicio de DoingLio no tiene su token instalado.'}
  $raw=(Get-Content $path -Raw).Trim()
  $secure=ConvertTo-SecureString $raw
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
# Directory key scoped to this installation; never sent to the browser or logged.
function Get-DoingLioCoreDirectoryKey {
  param([string]$Root,[string]$InstallationId)
  $guid=[guid]::Empty
  if(-not [guid]::TryParse($InstallationId,[ref]$guid) -or $guid -eq [guid]::Empty){throw 'Identificador de instalacion invalido.'}
  $path=Join-Path $Root ('phone_directory_'+$guid.ToString('D')+'.dat')
  if(-not (Test-Path $path)){
    $bytes=New-Object byte[] 32
    $rng=[System.Security.Cryptography.RandomNumberGenerator]::Create()
    try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
    $key=([BitConverter]::ToString($bytes)).Replace('-','').ToLowerInvariant()
    $secure=ConvertTo-SecureString -String $key -AsPlainText -Force
    try{[IO.File]::WriteAllText($path,($secure|ConvertFrom-SecureString),[Text.Encoding]::UTF8)}finally{$key=''}
  }
  $secure=ConvertTo-SecureString ((Get-Content $path -Raw).Trim())
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try{return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
}
function Get-DoingLioVerifiedPhones {
  param([string]$Root,$Saved,[string]$Database,[int[]]$Stations)
  $token='';$key=''
  if($null -eq $Saved -or $Saved.linked -ne $true){return @{state='unlinked';items=@()}}
  try{
    $selected=@($Saved.stations|ForEach-Object{[int]$_}|Where-Object{$Stations -contains $_}|Sort-Object -Unique)
    if(-not $selected.Count -or -not $Database -or $Saved.database -ine $Database){return @{state='unverified';items=@()}}
    $token=Get-DoingLioCoreWorkerToken -Root $Root
    $key=Get-DoingLioCoreDirectoryKey -Root $Root -InstallationId ([string]$Saved.installation_id)
    $body=@{action='installation_phone_directory';installation_id=[string]$Saved.installation_id;phone=[string]$Saved.phone;database_name=$Database;station_ids=$selected;read_key=$key}|ConvertTo-Json -Depth 5 -Compress
    $r=Invoke-RestMethod -Uri 'https://pddsehshgfynpmibjqhj.supabase.co/functions/v1/doinglio-sql-queue' -Method POST -Headers @{'x-doinglio-token'=$token} -ContentType 'application/json' -Body $body -TimeoutSec 15
    if($r.ok -ne $true -or [string]$r.database_name -ine $Database -or ((@($r.station_ids|Sort-Object)-join ',') -ne ($selected -join ','))){return @{state='unverified';items=@()}}
    $items=@()
    foreach($item in @($r.phones|Where-Object{$null -ne $_})){
      $ids=@($item.station_ids|ForEach-Object{[int]$_})
      if([string]$item.phone -notmatch '^\d{9,15}$' -or $item.status -notin @('active','disabled','expired') -or -not $ids.Count -or @($ids|Where-Object{$selected -notcontains $_}).Count){return @{state='unverified';items=@()}}
      $items+=@{phone=[string]$item.phone;role=[string]$item.role;station_ids=$ids;status=[string]$item.status}
    }
    return @{state='verified';items=$items}
  }catch{return @{state='unverified';items=@()}}finally{$token='';$key='';$body=''}
}
function Get-DoingLioCoreStatus {
  param([string]$Root,[bool]$SqlConnected,[string]$Database,[int[]]$Stations)
  $path=Join-Path $Root 'doinglio_core_link.json'
  $saved=$null
  if(Test-Path $path){try{$saved=Get-Content $path -Raw | ConvertFrom-Json}catch{}}
  $masked=''
  if($null -ne $saved){
    $digits=([string]$saved.phone -replace '[^0-9]','')
    if($digits.Length -ge 3){$masked='***'+$digits.Substring($digits.Length-3)}
  }
  $directory=if($SqlConnected){Get-DoingLioVerifiedPhones -Root $Root -Saved $saved -Database $Database -Stations $Stations}else{@{state='unverified';items=@()}}
  return @{
    phonesStatus=$directory.state;phones=@($directory.items);
    ok=$true;sqlConnected=$SqlConnected;database=$Database;stations=@($Stations);
    workerTokenInstalled=(Test-Path (Join-Path $Root 'sql_queue_token.dat'));
    linked=($null -ne $saved -and $saved.linked -eq $true);
    linkedPhone=$masked;
    savedAdmin=$(if($saved.linked -eq $true -and $digits -match '^\d{9,15}
    linkedStations=$(if($null -ne $saved -and $saved.linked -eq $true){@($saved.stations)}else{@()})
  }
}
function Set-DoingLioCoreLink {
  param([string]$Root,[string]$Phone,[int[]]$Selected,[int[]]$Available,[string]$Database,[bool]$Confirmed)
  $phone=($Phone -replace '[^0-9]','')
  if($phone -notmatch '^\d{9,15}$' -or -not $Confirmed){throw 'Indica el telefono completo y confirma la vinculacion.'}
  $stations=@($Selected|Sort-Object -Unique)
  if($stations.Count -lt 1 -or $stations.Count -gt 64){throw 'Selecciona al menos una estacion.'}
  foreach($id in $stations){if($id -lt 1 -or $Available -notcontains $id){throw 'Hay una estacion que no pertenece a esta base SQL.'}}
  if([string]::IsNullOrWhiteSpace($Database)){throw 'Primero conecta SQL desde Nucleo > Datos.'}
  $path=Join-Path $Root 'doinglio_core_link.json'
  $saved=$null
  if(Test-Path $path){try{$saved=Get-Content $path -Raw | ConvertFrom-Json}catch{}}
  if($null -ne $saved -and $saved.linked -eq $true -and [string]$saved.phone -ne $phone){
    throw 'Este nucleo ya esta vinculado a otro administrador. No se permite cambiarlo sin desvinculacion.'
  }
  $id=if($null -ne $saved -and [string]$saved.installation_id){[string]$saved.installation_id}else{[guid]::NewGuid().ToString()}
  $local=@{installation_id=$id;phone=$phone;stations=$stations;database=$Database;linked=($null -ne $saved -and $saved.linked -eq $true)}
  # Persistir solamente la identidad confirmada por Supabase.
  $token=Get-DoingLioCoreWorkerToken -Root $Root
  try {
    $body=@{action='link_installation';installation_id=$id;phone=$phone;station_ids=$stations;database_name=$Database;confirmed=$true}|ConvertTo-Json -Depth 4 -Compress
    $response=Invoke-RestMethod -Uri 'https://pddsehshgfynpmibjqhj.supabase.co/functions/v1/doinglio-sql-queue' -Method POST -Headers @{'x-doinglio-token'=$token} -ContentType 'application/json' -Body $body -TimeoutSec 20
    if($response.ok -ne $true -or $response.linked -ne $true){throw 'DoingLio no confirmo el vinculo.'}
    $canonical=[string]$response.installation_id
    $validated=[guid]::Empty
    if(-not [guid]::TryParse($canonical,[ref]$validated)){throw 'DoingLio no devolvio un identificador valido.'}
    $local.installation_id=$canonical
    $local.linked=$true
    $check=Get-DoingLioVerifiedPhones -Root $Root -Saved $local -Database $Database -Stations $Available
    if($check.state -ne 'verified' -or -not @($check.items|Where-Object{$_.phone -eq $phone -and $_.role -in @('admin','owner') -and $_.status -eq 'active'}).Count){
      throw 'DoingLio no verifico la clave y el administrador de esta instalacion. Se conserva el vinculo anterior.'
    }
    [IO.File]::WriteAllText($path,($local|ConvertTo-Json -Compress),[Text.Encoding]::UTF8)
    return @{ok=$true;linked=$true;stationIds=$stations;phoneLast3=$phone.Substring($phone.Length-3)}
  } finally {$token=''}
}
 -and (-not $Database -or $saved.database -ieq $Database)){$digits}else{''})
    savedDatabase=[string]$saved.database
    signalConfirmed=$(try{
      $receipt=Get-Content -LiteralPath (Join-Path $Root 'station_signal.json') -Raw -ErrorAction Stop|ConvertFrom-Json
      $age=([datetime]::UtcNow.Ticks-[long]$receipt.ticks)/10000000
      [bool]($SqlConnected -and $directory.state -eq 'verified' -and $receipt.id -eq $saved.installation_id -and $receipt.db -ieq $Database -and $age -ge 0 -and $age -lt 150 -and (@($receipt.stations|Sort-Object) -join ',') -eq (@($saved.stations|Sort-Object) -join ','))
    }catch{$false})
    linkedStations=$(if($null -ne $saved -and $saved.linked -eq $true){@($saved.stations)}else{@()})
  }
}
function Set-DoingLioCoreLink {
  param([string]$Root,[string]$Phone,[int[]]$Selected,[int[]]$Available,[string]$Database,[bool]$Confirmed)
  $phone=($Phone -replace '[^0-9]','')
  if($phone -notmatch '^\d{9,15}$' -or -not $Confirmed){throw 'Indica el telefono completo y confirma la vinculacion.'}
  $stations=@($Selected|Sort-Object -Unique)
  if($stations.Count -lt 1 -or $stations.Count -gt 64){throw 'Selecciona al menos una estacion.'}
  foreach($id in $stations){if($id -lt 1 -or $Available -notcontains $id){throw 'Hay una estacion que no pertenece a esta base SQL.'}}
  if([string]::IsNullOrWhiteSpace($Database)){throw 'Primero conecta SQL desde Nucleo > Datos.'}
  $path=Join-Path $Root 'doinglio_core_link.json'
  $saved=$null
  if(Test-Path $path){try{$saved=Get-Content $path -Raw | ConvertFrom-Json}catch{}}
  if($null -ne $saved -and $saved.linked -eq $true -and [string]$saved.phone -ne $phone){
    throw 'Este nucleo ya esta vinculado a otro administrador. No se permite cambiarlo sin desvinculacion.'
  }
  $id=if($null -ne $saved -and [string]$saved.installation_id){[string]$saved.installation_id}else{[guid]::NewGuid().ToString()}
  $local=@{installation_id=$id;phone=$phone;stations=$stations;database=$Database;linked=($null -ne $saved -and $saved.linked -eq $true)}
  # Persistir solamente la identidad confirmada por Supabase.
  $token=Get-DoingLioCoreWorkerToken -Root $Root
  try {
    $body=@{action='link_installation';installation_id=$id;phone=$phone;station_ids=$stations;database_name=$Database;confirmed=$true}|ConvertTo-Json -Depth 4 -Compress
    $response=Invoke-RestMethod -Uri 'https://pddsehshgfynpmibjqhj.supabase.co/functions/v1/doinglio-sql-queue' -Method POST -Headers @{'x-doinglio-token'=$token} -ContentType 'application/json' -Body $body -TimeoutSec 20
    if($response.ok -ne $true -or $response.linked -ne $true){throw 'DoingLio no confirmo el vinculo.'}
    $canonical=[string]$response.installation_id
    $validated=[guid]::Empty
    if(-not [guid]::TryParse($canonical,[ref]$validated)){throw 'DoingLio no devolvio un identificador valido.'}
    $local.installation_id=$canonical
    $local.linked=$true
    [IO.File]::WriteAllText($path,($local|ConvertTo-Json -Compress),[Text.Encoding]::UTF8)
    return @{ok=$true;linked=$true;stationIds=$stations;phoneLast3=$phone.Substring($phone.Length-3)}
  } finally {$token=''}
}
