<#
Sets up Job Apply for one more person on this Windows machine: their own Windows account, their own copy of the app
with empty private\ and data\ folders and their own ports, and a sign-in on the gateway. Run it in an Administrator
PowerShell from the project folder, for example:

    powershell -ExecutionPolicy Bypass -File .\windows\new-user.ps1 -UserName ibrahim -ServerPort 5071 -DashboardPort 4174

It asks for the new Windows password and the gateway password itself, and never prints either. It copies nothing
of yours: the new person adds their own resume, API key and answers. Run it once per person.
#>
param(
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-z][a-z0-9_.-]{1,19}$')][string]$UserName,
    [Parameter(Mandatory = $true)][ValidateRange(1024, 65535)][int]$ServerPort,
    [Parameter(Mandatory = $true)][ValidateRange(1024, 65535)][int]$DashboardPort,
    [string]$CopiesFolder = 'C:\JobApplyCopies',
    [string]$Repository = 'https://github.com/nanecitaha/JopApplyAutomation.git',
    [string]$Branch = 'dev',
    [string]$GatewayUsers = ''
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $PSScriptRoot

function Stop-Setup([string]$message) {
    Write-Host "`n$message" -ForegroundColor Red
    exit 1
}

# ---------- checks first, so nothing is half made ----------
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Stop-Setup 'Run this in PowerShell opened with "Run as administrator".' }
if ($ServerPort -in 5070, 4173 -or $DashboardPort -in 5070, 4173) { Stop-Setup '5070 and 4173 are the first copy''s ports. Pick others, like 5071 and 4174.' }
if ($ServerPort -eq $DashboardPort) { Stop-Setup 'The two ports must differ.' }
foreach ($port in $ServerPort, $DashboardPort) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { Stop-Setup "Port $port is in use." }
}
Get-ChildItem $CopiesFolder -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    $other = Join-Path $_.FullName 'JopApplyAutomation\private\config.json'
    if (Test-Path $other) {
        $ports = (Get-Content $other -Raw | ConvertFrom-Json).ports
        if ($ports -and ($ports.server -in $ServerPort, $DashboardPort -or $ports.dashboard -in $ServerPort, $DashboardPort)) {
            Stop-Setup "Those ports belong to $($_.Name)'s copy."
        }
    }
}
if (Get-LocalUser -Name $UserName -ErrorAction SilentlyContinue) { Stop-Setup "A Windows account called $UserName already exists." }

# The copies folder belongs to administrators. Any account may make folders on C:\ and keeps owning what it made,
# so a folder someone else made, or a person's folder that already exists, could be changed by them later.
if (Test-Path $CopiesFolder) {
    $owner = (Get-Acl -LiteralPath $CopiesFolder).Owner
    if ($owner -notmatch '\\(Administrators|SYSTEM)$' -and $owner -ne "${env:COMPUTERNAME}\${env:USERNAME}") {
        Stop-Setup "$CopiesFolder belongs to $owner, not to administrators. Check who made it, remove it, then run this again."
    }
} else {
    New-Item -ItemType Directory $CopiesFolder | Out-Null
}
foreach ($step in @(@('/setowner', '*S-1-5-32-544', '/T', '/C'),
                    @('/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-545:(RX)'))) {
    & icacls $CopiesFolder @step /Q | Out-Null
    if ($LASTEXITCODE) { Stop-Setup "Could not lock $CopiesFolder to administrators." }
}
$personFolder = Join-Path $CopiesFolder $UserName
$target = Join-Path $personFolder 'JopApplyAutomation'
if (Test-Path $personFolder) { Stop-Setup "$personFolder already exists. Check who made it and remove it first." }

# Every person runs the app under their own account, so Python, Node, Git and LibreOffice must be installed for all users.
$machinePython = @("$env:ProgramFiles\Python312\python.exe", "$env:ProgramFiles\Python313\python.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$missing = @()
if (-not $machinePython) { $missing += 'Python 3 for all users:  winget install Python.Python.3.12 --scope machine' }
if (-not (Test-Path "$env:ProgramFiles\nodejs\node.exe")) { $missing += 'Node.js for all users:  winget install OpenJS.NodeJS.LTS --scope machine' }
if (-not (Test-Path "$env:ProgramFiles\Git\cmd\git.exe")) { $missing += 'Git for all users:  winget install Git.Git --scope machine' }
if (-not (Test-Path "$env:ProgramFiles\LibreOffice\program\soffice.exe")) { $missing += 'LibreOffice:  winget install TheDocumentFoundation.LibreOffice' }
if ($missing) { Stop-Setup ("Install these first, then run this again:`n  " + ($missing -join "`n  ")) }

# ---------- the Windows account ----------
Write-Host "Windows account for $UserName (they sign in to Remote Desktop with it)."
$password = Read-Host 'New Windows password for them' -AsSecureString
New-LocalUser -Name $UserName -Password $password -PasswordNeverExpires:$false -UserMayNotChangePassword:$false -Description 'Job Apply' | Out-Null
Add-LocalGroupMember -Group 'Users' -Member $UserName
Add-LocalGroupMember -SID 'S-1-5-32-555' -Member $UserName  # Remote Desktop Users, under any Windows language
$password = $null

# ---------- their copy, readable only by them and administrators ----------
New-Item -ItemType Directory $personFolder | Out-Null
& icacls $personFolder /inheritance:r /grant:r "${env:COMPUTERNAME}\${UserName}:(OI)(CI)F" '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' | Out-Null
& "$env:ProgramFiles\Git\cmd\git.exe" clone --quiet --branch $Branch $Repository $target
if ($LASTEXITCODE) { Stop-Setup "Could not copy the app from $Repository." }
New-Item -ItemType Directory -Force (Join-Path $target 'private'), (Join-Path $target 'data') | Out-Null
$config = Get-Content (Join-Path $target 'config.example.json') -Raw | ConvertFrom-Json
$config | Add-Member -NotePropertyName ports -NotePropertyValue ([ordered]@{ server = $ServerPort; dashboard = $DashboardPort }) -Force
$configPath = Join-Path $target 'private\config.json'
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
# The access key, made now so the gateway can be told it. The launcher uses the same file.
& $machinePython -c "import sys; sys.path.insert(0, r'$target\server'); import access_key; access_key.load(r'$configPath', create=True)"
if ($LASTEXITCODE) { Stop-Setup 'Could not make the access key.' }
& icacls $personFolder /setowner "${env:COMPUTERNAME}\${UserName}" /T /C /Q | Out-Null

# ---------- the gateway sign-in ----------
Write-Host "`nGateway sign-in for $UserName (for the dashboard from a phone or another computer)."
$gatewayArgs = @((Join-Path $here 'gateway\gateway.py'))
if ($GatewayUsers) { $gatewayArgs += @('--users', $GatewayUsers) }
& $machinePython @gatewayArgs add-user $UserName --dashboard-port $DashboardPort --key-file (Join-Path $target 'private\access-key')
if ($LASTEXITCODE) { Write-Host 'The gateway sign-in was not added. Run gateway\gateway.py add-user later.' -ForegroundColor Yellow }

Write-Host @"

Done. $UserName's copy is in $target, on ports $ServerPort (server) and $DashboardPort (dashboard).

What $UserName does, signed in to Remote Desktop as ${UserName}:
  1. Open $target and double-click Job Apply.cmd. The first start installs what it needs.
  2. Put their own files in private\: Template.docx, resume-backup.pdf, .env with their own ANTHROPIC_API_KEY,
     and optionally answer-style.md and answer-bank.json. Set file_name and home_location in private\config.json.
  3. In Chrome: chrome://extensions, Developer mode, Load unpacked, choose $target\filler.
     In the extension's Settings: Server URL http://localhost:$ServerPort, and Access key = the text in
     $target\private\access-key.

Before their first run, ask them (README, "Setting up for a new person"):
  - Are you a U.S. citizen? Do you hold or can you get a security clearance? (Dashboard skip switches.)
  - Their own standard answers, in their own words. Never copy another person's.

Windows Server allows two Remote Desktop sessions at once without extra licenses.
"@
