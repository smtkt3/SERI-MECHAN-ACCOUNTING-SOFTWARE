[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Qwen-local'
$model=Join-Path $base 'Qwen3-1.7B.gguf'
$server=Join-Path $base 'cpu-b13598/llama-server.exe'
if(!$IsWindows -or (Get-NetTCPConnection -LocalPort 4891 -State Listen -ErrorAction SilentlyContinue)){throw 'Expected free local model port'}
if((Get-FileHash -LiteralPath $model).Hash -ne '3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6'){throw 'Check Qwen3 weights'}
$secret=Join-Path $base 'inference.key'
if(!(Test-Path -LiteralPath $secret)){
 $user=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $acl=[Security.AccessControl.FileSecurity]::new()
 $acl.SetAccessRuleProtection($true,$false)
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user,'FullControl','Allow'))
 $fs=[IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($secret),'CreateNew','Write','None',4096,'None',$acl)
 try{$fs.Write([Text.Encoding]::ASCII.GetBytes([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))))}finally{$fs.Dispose()}
}
if((Get-Content -LiteralPath $secret -Raw) -cnotmatch '^[A-F0-9]{64}$'){throw 'Invalid credential'}
$opts=@('--offline','--host','127.0.0.1','--port','4891','--api-key-file','inference.key','-m','Qwen3-1.7B.gguf','--alias','seri-qwen3','--no-webui','--no-agent','--no-slots','--reasoning','off','--jinja','--parallel','1','-t','3','-tb','4','-c','1536','-b','128','-ub','128','--cache-ram','0','--sleep-idle-seconds','-1','--log-disable')
$p=Start-Process -FilePath $server -ArgumentList $opts -WorkingDirectory $base -WindowStyle Hidden -PassThru
try {
 $ready=$false
 for($i=0;$i -lt 90;$i++){
  if($p.HasExited){throw 'Model exited during startup'}
  try{
   $r=Invoke-RestMethod 'http://127.0.0.1:4891/health' -TimeoutSec 3
   if($r.status -eq 'ok'){$ready=$true;break}
  }catch{}
  Start-Sleep -Milliseconds 500
 }
 $address=Get-NetTCPConnection -LocalPort 4891 -State Listen
 if(!$ready -or $address.OwningProcess -ne $p.Id -or $address.LocalAddress -ne '127.0.0.1'){throw 'Check binding'}
 # Prime the decoder once with a fixed public example. No background polling or user data.
 $warmBody='{"prompt":"<|im_start|>system\nClassify a travel business question. tickets = number sold. customers = number of buyers. sales = value sold. comparison = compare performance. forecast = projected sales. cash = bank or cash in hand. receivable = customers owe us. payable = we owe suppliers. collections = payments received. overview = financial summary. earnings = profit or expenses. investigation = unusual sales. help = greetings or help. unclear = unsupported. For a follow-up keep the previous topic if relevant. Return one topic only. /no_think<|im_end|>\n<|im_start|>user\nQuestion: how many tickets today<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n{\"topic\":\"","grammar":"root ::= \"tickets\" | \"customers\" | \"sales\" | \"comparison\" | \"forecast\" | \"cash\" | \"receivable\" | \"payable\" | \"collections\" | \"overview\" | \"earnings\" | \"investigation\" | \"help\" | \"unclear\"","seed":7,"temperature":0,"n_predict":20,"cache_prompt":true}'
 $headers=@{Authorization='Bearer '+[IO.File]::ReadAllText($secret)}
 try {
  $response=Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:4891/completion' -Body $warmBody -ContentType 'application/json' -Headers $headers -TimeoutSec 30 -MaximumRedirection 0
  if($response.content -ne 'tickets'){throw 'Unexpected local topic'}
 }finally{$headers.Clear()}
 "Qwen3 ready and primed on loopback, PID $($p.Id)"
}catch{
 if(!$p.HasExited){Stop-Process -Id $p.Id}
 throw 'Offline model startup or warm-up failed'
}
