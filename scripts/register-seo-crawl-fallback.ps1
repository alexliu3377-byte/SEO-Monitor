[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if ((Get-TimeZone).BaseUtcOffset.TotalHours -ne 8) {
    throw 'The Windows task expects Malaysia time (UTC+8).'
}

$name = 'Qixin SEO Crawl Fallback'
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    throw "The task already exists. Verify its state before replacing it."
}

$base = 'C:\trend-collector-data\seo-crawl'
$installed = Join-Path $base 'scripts'
$launcher = 'C:\trend-collector-data\background-launcher\run-hidden.vbs'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
    throw 'The existing Qixin hidden task launcher was not found.'
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$gitHubCli = (Get-Command gh.exe -ErrorAction Stop).Source
& $gitHubCli api -X GET repos/alexliu3377-byte/SEO-Monitor/actions/workflows/daily-crawl.yml --jq .state
if ($LASTEXITCODE -ne 0) { throw 'The current Windows user cannot read the SEO workflow.' }

New-Item -ItemType Directory -Path $installed -Force | Out-Null
foreach ($file in @('seo-crawl-schedule.mjs', 'windows-seo-crawl.mjs')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $installed
}
$entry = Join-Path $installed 'windows-seo-crawl.mjs'
$line = '"{0}" "{1}"' -f $node, $entry
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($line))
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //NoLogo "{0}" {1}' -f $launcher, $encoded) -WorkingDirectory $installed

$start = [datetime]::Today.AddMinutes(35)
$daily = New-ScheduledTaskTrigger -Daily -At $start
$repeated = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Hours 8 -Minutes 25)
$daily.Repetition = $repeated.Repetition
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $daily -Principal $principal -Settings $settings -Description 'SEO Actions fallback checks every five minutes from 00:35 MYT; 08:30 local completion report; no auto starts from 09:00.' | Out-Null
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State
