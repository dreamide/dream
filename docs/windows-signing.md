# Windows release signing

The [Package installers workflow](../.github/workflows/package-installers.yml)
requires Azure Artifact Signing on `v*` tags and manual runs with **Sign**
enabled. Manual runs default to unsigned builds. Only tag pushes publish a
release.

## Connect Azure to GitHub

1. Use a validated **Public Trust** certificate profile in the
   [Artifact Signing account](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart).
2. Create a dedicated Microsoft Entra app registration for release signing.
   Assign its service principal the
   [Artifact Signing Certificate Profile Signer role](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)
   on that profile.
3. In the app registration, add GitHub OIDC federated credentials with issuer
   `https://token.actions.githubusercontent.com` and audience
   `api://AzureADTokenExchange`. Use the repository's immutable subject prefix.
   Check it with `gh api repos/umami-software/dream/actions/oidc/customization/sub --jq .sub_claim_prefix`.

For release tags, use a [flexible federated credential](https://learn.microsoft.com/en-us/entra/workload-id/workload-identities-set-up-flexible-federated-identity-credential)
with this claims matching expression. An exact subject treats the wildcard
literally.

```text
claims['sub'] matches 'repo:umami-software@105618662/dream@1235192304:ref:refs/tags/v*' and claims['repository_id'] eq '1235192304'
```

For manual signed builds from `main`, add a second credential with this exact
subject.

```text
repo:umami-software@105618662/dream@1235192304:ref:refs/heads/main
```

Restrict who can push release tags and changes to `main`. Workflows on trusted
refs with `id-token: write` can request a token for the signing identity.

## Configure GitHub Actions

Under **Settings → Secrets and variables → Actions**, set these repository
values. OIDC uses short-lived tokens and requires no client secret.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `AZURE_CLIENT_ID` | Entra application (client) ID |
| Secret | `AZURE_TENANT_ID` | Directory (tenant) ID |
| Secret | `AZURE_SUBSCRIPTION_ID` | Subscription containing the signing account |
| Variable | `AZURE_SIGNING_ENDPOINT` | Account's regional endpoint, e.g. `https://eus.codesigning.azure.net/` |
| Variable | `AZURE_SIGNING_ACCOUNT_NAME` | Artifact Signing account name |
| Variable | `AZURE_SIGNING_CERTIFICATE_PROFILE_NAME` | Public Trust certificate profile name |

Before tagging a release, run **Package installers** on `main` with signing
enabled. Check the Windows job for verified, timestamped signatures on
`Dream.exe`, `dream-host.exe`, the NSIS uninstaller and `Dream-windows-x64.exe`.
The `dream-windows` artifact contains the installer, blockmap and `latest.yml`.

## Build locally

On Windows with PowerShell 7, the .NET 10 x64 SDK and Azure CLI, give your
own user the same signer role. Set the three signing variables in
`.env.local` or the shell, then run in PowerShell 7.

```powershell
Install-Module ArtifactSigning -RequiredVersion 0.1.24 -Repository PSGallery -Scope CurrentUser
az login
pnpm package:win:signed
```

The verified installer and update files go to `release/`. Use
`pnpm package:win` for a local build without Azure.
