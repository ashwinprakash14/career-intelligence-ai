param(
  [string]$ShortcutName = 'Career Intelligence AI',
  [switch]$NoStartup,
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).ProviderPath
$node = (Get-Command node.exe -ErrorAction Stop).Source
$launcher = Join-Path $PSScriptRoot 'dashboard-launcher.mjs'
if (-not (Test-Path -LiteralPath $launcher)) {
  throw "Dashboard launcher not found: $launcher"
}

$localAppDir = Join-Path $env:LOCALAPPDATA 'career-intelligence-ai'
$startupDir = [Environment]::GetFolderPath('Startup')
$desktopDir = [Environment]::GetFolderPath('Desktop')

$startupVbs = Join-Path $startupDir "$ShortcutName.vbs"
$openVbs = Join-Path $localAppDir 'launch-dashboard-open.vbs'
$desktopLnk = Join-Path $desktopDir "$ShortcutName.lnk"

if ($Uninstall) {
  foreach ($item in @($startupVbs, $openVbs, $desktopLnk)) {
    if (Test-Path -LiteralPath $item) {
      Remove-Item -LiteralPath $item -Force
      Write-Output "Removed $item"
    }
  }
  exit 0
}

$silentVbsContent = @"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "$repoRoot"
WshShell.Run """$node"" ""$launcher""", 0, False
"@

$openVbsContent = @"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "$repoRoot"
WshShell.Run """$node"" ""$launcher"" --open", 0, False
"@

if ($DryRun) {
  [PSCustomObject]@{
    repoRoot   = $repoRoot
    nodePath   = $node
    launcher   = $launcher
    startupVbs = if ($NoStartup) { $null } else { $startupVbs }
    openVbs    = $openVbs
    desktopLnk = $desktopLnk
  } | ConvertTo-Json -Depth 3
  exit 0
}

New-Item -ItemType Directory -Path $localAppDir -Force | Out-Null
Set-Content -LiteralPath $openVbs -Value $openVbsContent -Encoding ASCII

if (-not $NoStartup) {
  Set-Content -LiteralPath $startupVbs -Value $silentVbsContent -Encoding ASCII
}

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($desktopLnk)
$sc.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$sc.Arguments = "`"$openVbs`""
$sc.WorkingDirectory = $repoRoot
$sc.Description = "Open $ShortcutName Localhost Dashboard (127.0.0.1:3000/discovery)"
$sc.IconLocation = (Join-Path $env:SystemRoot 'System32\SHELL32.dll') + ',13'
$sc.WindowStyle = 7
$sc.Save()

Write-Output "Installed Desktop shortcut: $desktopLnk"
if (-not $NoStartup) {
  Write-Output "Installed silent Startup launcher: $startupVbs"
}
