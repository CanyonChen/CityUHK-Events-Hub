$ErrorActionPreference = 'Stop'
$launcher = Join-Path (Split-Path $PSScriptRoot -Parent) 'Start-Local.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcher,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$function = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-AvailableApiPort' }, $true)
if (-not $function) { throw 'API port chooser was not found' }
# Load only the pure port-selection function; do not run Docker, npm or the application.
. ([ScriptBlock]::Create($function.Extent.Text))
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
$occupied = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$occupied.Server.ExclusiveAddressUse = $true
$occupied.Start()
try {
    $occupiedPort = $occupied.LocalEndpoint.Port
    if ($occupiedPort -gt 65514) { throw 'Ephemeral test port too close to the port range limit; rerun the test' }
    $chosen = Get-AvailableApiPort -PreferredPort $occupiedPort
    Assert-True ($chosen -ne $occupiedPort) 'An unrelated listener must not be reused'
    Assert-True $occupied.Server.IsBound 'The unrelated listener was stopped'
    Write-Output 'PASS occupied port is skipped while its listener stays running'
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $chosen)
    $probe.Server.ExclusiveAddressUse = $true
    try { $probe.Start(); Assert-True $probe.Server.IsBound 'Chosen port was not bindable' } finally { $probe.Stop() }
    Write-Output 'PASS chosen API port is bindable'
    # This record models an entry already validated by Get-OwnedProcesses.
    $record = [PSCustomObject]@{ name='api'; pid=[Diagnostics.Process]::GetCurrentProcess().Id; port=$occupiedPort }
    $reused = Get-AvailableApiPort -PreferredPort $chosen -Existing @($record)
    Assert-True ($reused -eq $occupiedPort) 'An existing verified API must keep its port'
    Write-Output 'PASS tracked API port is retained on restart'
} finally { $occupied.Stop() }
