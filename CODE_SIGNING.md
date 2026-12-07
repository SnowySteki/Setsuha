# Code Signing Policy

## Status

- **Current Status:** Pending approval by **SignPath Foundation**
- *Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).*

---

## Why Setsuha Uses Code Signing

Windows Authenticode code signing verifies that release executables and installers come directly from Setsuha's public GitHub build pipeline without modification, helping clear Windows Defender SmartScreen "Unknown publisher" warnings once download reputation is established.

## Signing Infrastructure

- **Service:** [SignPath.io](https://signpath.io/)
- **Certificate Authority / Publisher:** [SignPath Foundation](https://signpath.org/)
- **Key Management:** Private signing keys are generated and stored inside SignPath's Hardware Security Module (HSM). Project maintainers never have direct access to the private key.

## Covered Artifacts

This policy covers official Windows release binaries published on [GitHub Releases](https://github.com/SnowySteki/Setsuha/releases):

- **Windows Installer:** `Setsuha_<version>_x64-setup.exe`
- **Portable Executable:** `setsuha.exe` inside `Setsuha_<version>_x64-portable.zip`

## Build and Approval Process

1. **Public Source Repository:** Every signed binary is built strictly from public source code in `SnowySteki/Setsuha`.
2. **Automated GitHub-Hosted CI:** Builds run only on GitHub-hosted `windows-latest` runners via [`.github/workflows/release.yml`](.github/workflows/release.yml). Local builds compiled on personal machines are never submitted for signing.
3. **Protected Default Branch & MFA:** Branch protection rules guard `main`, and multi-factor authentication (MFA) is required on both GitHub and SignPath accounts.
4. **Manual Release Approval:** Release signing requests require explicit approval in SignPath before a signature is applied.

## Team Roles

- **Maintainer / Reviewer / Approver:** `SnowySteki`

## Privacy Policy

Setsuha runs strictly offline as a local desktop reader and does not collect, store, or transmit any telemetry, usage analytics, or personal data. All reading progress, preferences, and render caches are stored locally on your PC (in Windows AppData for installed builds, or in the local `data\` folder for portable builds). Outbound network connections occur only if you explicitly click an external web link inside a book.

## Verifying a Download

Once SignPath signing is active, you can verify any official binary:

- **Windows File Explorer:** Right-click the `.exe` -> **Properties** -> **Digital Signatures** -> confirm the signer is **SignPath Foundation**.
- **PowerShell:**
  ```powershell
  Get-AuthenticodeSignature .\Setsuha_1.0.0_x64-setup.exe | Format-List Status, SignerCertificate
  ```
- **Checksums:** Every GitHub release also includes `SHA256SUMS.txt` for verifying download integrity.
