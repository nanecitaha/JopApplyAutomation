# Renews the Let's Encrypt certificates for the Job Apply IIS site when they are due, and moves the site's HTTPS
# bindings to the new ones. Run by the scheduled task "Job Apply certificate renewal".
# Each certificate (a Posh-ACME order, by its MainDomain) goes on the https bindings whose host names are listed:
# the domain one on its SNI bindings, and, while the old address still has to work, the IP one on the binding with
# no host name ('').
$ErrorActionPreference = 'Stop'
$env:POSHACME_HOME = 'C:\ProgramData\JobApplyAcme'
$site = 'JobApply'
$certificates = @(
    @{ MainDomain = 'YOUR.DOMAIN';  Hosts = @('YOUR.DOMAIN', 'www.YOUR.DOMAIN') }
    @{ MainDomain = 'YOUR.ADDRESS'; Hosts = @('') }
)
$log = Join-Path $env:POSHACME_HOME 'renew.log'
function Note($m) { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m) }
function HostOf($binding) { ($binding.bindingInformation -split ':', 3)[2] }
$failed = $false
try {
    Import-Module Posh-ACME -RequiredVersion 4.35.0
    Import-Module WebAdministration
    Set-PAServer LE_PROD
} catch {
    Note "FAILED: $($_.Exception.Message)"
    exit 1
}
foreach ($c in $certificates) {
    $name = $c.MainDomain
    try {
        $null = Submit-Renewal -MainDomain $name
        $cert = Get-PACertificate -MainDomain $name
        $installed = $false
        $old = @()
        foreach ($h in $c.Hosts) {
            $binding = Get-WebBinding -Name $site -Protocol https | Where-Object { (HostOf $_) -eq $h }
            if (-not $binding) { throw "No https binding on $site for host '$h'." }
            if ($binding.certificateHash -ne $cert.Thumbprint) {
                if (-not $installed) { Install-PACertificate -PACertificate $cert; $installed = $true }
                if ($binding.certificateHash) { $old += $binding.certificateHash }
                $binding.AddSslCertificate($cert.Thumbprint, 'My')
            }
        }
        if ($installed) {
            # Take away an old certificate only when no binding uses it any more.
            $inUse = Get-WebBinding -Protocol https | ForEach-Object { $_.certificateHash }
            foreach ($o in ($old | Select-Object -Unique)) {
                if ($inUse -notcontains $o) { Get-ChildItem "Cert:\LocalMachine\My\$o" -ErrorAction SilentlyContinue | Remove-Item }
            }
            Note "${name}: renewed: $($cert.Thumbprint), good until $($cert.NotAfter)"
        } else {
            Note "${name}: Not due. Good until $($cert.NotAfter)"
        }
    } catch {
        Note "${name}: FAILED: $($_.Exception.Message)"
        $failed = $true
    }
}
Get-ChildItem $env:POSHACME_HOME -Filter renew.log | Where-Object Length -gt 1MB | ForEach-Object { Set-Content $_.FullName (Get-Content $_.FullName -Tail 500) }
if ($failed) { exit 1 }
