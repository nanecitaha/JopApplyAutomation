# Renews the Let's Encrypt certificate for the Job Apply IIS site (6-day IP certificate) when it is due,
# and moves the site's HTTPS binding to the new one. Run by the scheduled task "Job Apply certificate renewal".
$ErrorActionPreference = 'Stop'
$env:POSHACME_HOME = 'C:\ProgramData\JobApplyAcme'
$log = Join-Path $env:POSHACME_HOME 'renew.log'
function Note($m) { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m) }
try {
    Import-Module Posh-ACME -RequiredVersion 4.35.0
    Import-Module WebAdministration
    Set-PAServer LE_PROD
    $new = Submit-Renewal -MainDomain 'YOUR.ADDRESS'
    $cert = Get-PACertificate -MainDomain 'YOUR.ADDRESS'
    $binding = Get-WebBinding -Name 'JobApply' -Protocol https
    if ($binding.certificateHash -ne $cert.Thumbprint) {
        $old = $binding.certificateHash
        Install-PACertificate -PACertificate $cert
        $binding.AddSslCertificate($cert.Thumbprint, 'My')
        if ($old) { Get-ChildItem "Cert:\LocalMachine\My\$old" -ErrorAction SilentlyContinue | Remove-Item }
        Note "Renewed: $($cert.Thumbprint), good until $($cert.NotAfter)"
    } else {
        Note "Not due. Good until $($cert.NotAfter)"
    }
    Get-ChildItem $env:POSHACME_HOME -Filter renew.log | Where-Object Length -gt 1MB | ForEach-Object { Set-Content $_.FullName (Get-Content $_.FullName -Tail 500) }
} catch {
    Note "FAILED: $($_.Exception.Message)"
    exit 1
}
