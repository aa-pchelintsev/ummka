# Install Ummka on Linux

Use the [x86-64 Debian package](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.deb) on Ubuntu 24.04 or Linux Mint 22 Cinnamon or 22.3 MATE. Apply system updates first, including WebKitGTK. The package is for Intel and AMD PCs. This release does not include an ARM build.

## Install or update

Download the latest file. Open a terminal in the folder containing it and run the following command. If the browser added a number to the filename, use the actual filename.

```sh
sudo apt install ./ummka-linux-amd64.deb
```

Open **Ummka** from the applications menu as your normal user. Keep your desktop keyring unlocked to sign in and restore your account. On a minimal desktop without a Secret Service provider, install `gnome-keyring` and unlock the login keyring. See [GitLab sign-in and the server setting](server-setup.md#sign-in-with-gitlab) for supported login methods and security key limitations.

To update, quit Ummka, download the new package and repeat the same command. Installing this file does not add an apt repository. Updates retain your account, local history and drafts. If you used the development preview, sign in once. Your preview data remains in its separate profile.

## Verify the download

With a current GitHub CLI signed in, replace `vX.Y.Z` with the tag shown on the [release page](https://github.com/muxx/ummka/releases/latest).

```sh
gh attestation verify ummka-linux-amd64.deb --repo muxx/ummka \
  --signer-workflow muxx/ummka/.github/workflows/ci.yml --source-ref refs/tags/vX.Y.Z \
  --deny-self-hosted-runners
```
