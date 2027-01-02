$ErrorActionPreference='Stop'
$file=Join-Path $PSScriptRoot '../bridge/doinglio_core_link.ps1'
$tokens=$null;$errors=$null
[Management.Automation.Language.Parser]::ParseFile((Resolve-Path $file),[ref]$tokens,[ref]$errors)|Out-Null
if($errors.Count){$errors|ForEach-Object{Write-Host ('L'+$_.Extent.StartLineNumber+': '+$_.Message)};throw 'Core link syntax invalid'}
. $file
function Get-DoingLioCoreWorkerToken {param([string]$Root) return 'mock-token'}
$script:canonical='11111111-1111-4111-8111-111111111111'
$script:reject=$false
function Invoke-RestMethod {
  param($Uri,$Method,$Headers,$ContentType,$Body,$TimeoutSec)
  if($script:reject){throw 'mock rejection'}
  $q=$Body|ConvertFrom-Json
  if($q.database_name -ne 'TEST_DB' -or $q.confirmed -ne $true){throw 'invalid request'}
  return @{ok=$true;linked=$true;installation_id=$script:canonical}
}
$root=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $root|Out-Null
try {
 $p=Join-Path $root 'doinglio_core_link.json'
 $old=@{installation_id='22222222-2222-4222-8222-222222222222';phone='5491111111111';stations=@(1);database='OLD_DB';linked=$true}|ConvertTo-Json -Compress
 [IO.File]::WriteAllText($p,$old)
 $params=@{Root=$root;Phone='5491111111111';Selected=@(1);Available=@(1);Database='TEST_DB';Confirmed=$true}
 $script:reject=$true
 $failed=$false
 try {Set-DoingLioCoreLink @params|Out-Null}catch{$failed=$true}
 if(!$failed -or [IO.File]::ReadAllText($p) -ne $old){throw 'Rejected link overwrote saved identity'}
 $script:reject=$false
 Set-DoingLioCoreLink @params|Out-Null
 $saved=Get-Content $p -Raw|ConvertFrom-Json
 if($saved.installation_id -ne $script:canonical -or $saved.database -ne 'TEST_DB' -or !$saved.linked){throw 'Canonical link not persisted'}
 Set-DoingLioCoreLink @params|Out-Null
 if((Get-Content $p -Raw|ConvertFrom-Json).installation_id -ne $script:canonical){throw 'Retry not idempotent'}
 Write-Host 'Core relink: rejection preserves file; canonical ID persisted; retry idempotent'
} finally {Remove-Item -LiteralPath $root -Recurse -Force}
