param(
  [Parameter(Mandatory)]
  [string]$Path
)

$ErrorActionPreference = "Stop"
Import-Module ArtifactSigning -RequiredVersion 0.1.24

# Use the Azure CLI session from azure/login in CI or az login locally.
$signing = @{
  Endpoint = $env:AZURE_SIGNING_ENDPOINT
  CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT_NAME
  CertificateProfileName = $env:AZURE_SIGNING_CERTIFICATE_PROFILE_NAME
  Files = $Path
  FileDigest = "SHA256"
  TimestampRfc3161 = "http://timestamp.acs.microsoft.com"
  TimestampDigest = "SHA256"
  ExcludeEnvironmentCredential = $true
  ExcludeWorkloadIdentityCredential = $true
  ExcludeManagedIdentityCredential = $true
  ExcludeSharedTokenCacheCredential = $true
  ExcludeVisualStudioCredential = $true
  ExcludeVisualStudioCodeCredential = $true
  ExcludeAzurePowerShellCredential = $true
  ExcludeAzureDeveloperCliCredential = $true
  ExcludeInteractiveBrowserCredential = $true
}
Invoke-ArtifactSigning @signing

$signature = Get-AuthenticodeSignature -LiteralPath $Path
if ($signature.Status -ne "Valid" -or -not $signature.TimeStamperCertificate) {
  throw "Expected a valid, timestamped signature on $Path. $($signature.StatusMessage)"
}
Write-Host "Verified $Path signed by $($signature.SignerCertificate.Subject)"
