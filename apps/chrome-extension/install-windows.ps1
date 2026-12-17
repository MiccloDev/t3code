param([ValidatePattern('^[a-p]{32}$')][string] $ExtensionId)

$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'T3CodeChromeBridge'
New-Item -ItemType Directory -Force -Path $root | Out-Null
$extension = Join-Path $root 'extension'
New-Item -ItemType Directory -Force -Path $extension | Out-Null
Copy-Item -Path (Join-Path $PSScriptRoot 'extension/*') -Destination $extension -Force
Write-Output "Unpacked extension: $extension"

if (!$ExtensionId) {
    Write-Output 'Load the folder in chrome://extensions, then rerun with -ExtensionId <the ID shown in Chrome>.'
    return
}

$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int] $Matches[1] -lt 24) {
    throw 'Node.js 24 or later is required.'
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'native-host.mjs') -Destination $root -Force
$launcher = Join-Path $root 'native-host.cmd'
$manifest = Join-Path $root 'native-host.json'
if ($node -match '[^\x20-\x7e]' -or $root -match '[^\x20-\x7e]') {
    throw 'The prototype requires ASCII paths for Node.js and LocalAppData.'
}
$launcherBody = "@echo off`r`nsetlocal DisableDelayedExpansion`r`n`"$($node.Replace('%', '%%'))`" `"%~dp0native-host.mjs`"`r`n"
[System.IO.File]::WriteAllText($launcher, $launcherBody, [System.Text.Encoding]::ASCII)
@{
    name = 'com.t3code.chrome_tab'
    description = 'T3 Code local Chrome tab bridge'
    path = $launcher
    type = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding Ascii
$key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.t3code.chrome_tab'
New-Item -Path $key -Force | Out-Null
Set-Item -LiteralPath $key -Value $manifest
Write-Output 'Registered the native helper for this Windows account.'
