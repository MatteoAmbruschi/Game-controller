# Apre le porte del gioco SOLO verso la rete locale (LocalSubnet). Richiede amministratore.
#   pwsh -File scripts/firewall.ps1           (aggiunge le regole)
#   pwsh -File scripts/firewall.ps1 -Remove   (le rimuove)
param([switch]$Remove)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $args2 = @('-NoProfile', '-File', $PSCommandPath) + $(if ($Remove) { '-Remove' } else { @() })
  Start-Process pwsh -Verb RunAs -ArgumentList $args2 -Wait
  exit
}
Get-NetFirewallRule -DisplayName 'Swing Golf*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Remove) { Write-Host 'Regole rimosse.'; exit }
New-NetFirewallRule -DisplayName 'Swing Golf - controller UDP 47800' -Direction Inbound -Protocol UDP -LocalPort 47800 -RemoteAddress LocalSubnet -Action Allow -Profile Any | Out-Null
New-NetFirewallRule -DisplayName 'Swing Golf - web TCP 8080' -Direction Inbound -Protocol TCP -LocalPort 8080 -RemoteAddress LocalSubnet -Action Allow -Profile Any | Out-Null
Write-Host 'Regole firewall aggiunte (solo rete locale): UDP 47800, TCP 8080.'
Start-Sleep 2
