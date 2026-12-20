# Install Ummka on Linux

Choose one format. The AppImage and DEB share your profile, so quit Ummka before switching formats. Both need an unlocked desktop keyring to restore your account.

## AppImage

Download [Ummka for Linux x86-64](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.AppImage) into a writable folder on a local drive. Use Gear Lever or AppImageLauncher to add it to your applications menu, or run it directly.

```sh
chmod +x ummka-linux-amd64.AppImage
./ummka-linux-amd64.AppImage
```

The build targets Ubuntu 24.04 and newer compatible systems. If FUSE is unavailable, try `./ummka-linux-amd64.AppImage --appimage-extract-and-run`.

Ummka checks at startup, daily while visible and when you select **Settings → Application → Check now**. It downloads the new AppImage, verifies its signature and version, then replaces the file at the same path. Choose **Restart** when ready. Save edits and send or remove attachments if prompted.

Compatible helpers can also find updates through the embedded GitHub update information. Let one updater finish before using another. If replacement fails, check folder permissions and free space. You can quit Ummka and replace the file manually. Keep its name and location and make it executable again.

## Debian package

The next x86-64 Debian package targets Ubuntu 24.04 and 26.04, Debian 13, Linux Mint 22.3 and 27 Cinnamon, LMDE 7 and MX Linux 25.3 Xfce. Earlier releases through 0.1.55 require libraries that can be unavailable on Debian 13 and its derivatives. Apply system updates first, including WebKitGTK. The package is for Intel and AMD PCs. This release does not include an ARM build.

### Install or update

Download the [latest Debian package](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.deb) and [verify it](#verify-the-download). Open a terminal in the download folder and run the following command. Use the actual filename if it differs.

```sh
sudo apt install ./ummka-linux-amd64.deb
```

Open **Ummka** from the applications menu as your normal user. Keep your desktop keyring unlocked to sign in and restore your account. On a minimal desktop without a Secret Service provider, install `gnome-keyring` and unlock the login keyring. See [GitLab sign-in and the server setting](server-setup.md#sign-in-with-gitlab) for supported login methods and security key limitations.

### Get updates

If you use 0.1.42 or earlier, quit Ummka and install the new deb once using the command above. This does not add an APT repository.

By default, Ummka checks GitHub at startup and once a day while visible. You can also choose **Settings → Application → Check now**. Select **Download** to fetch the deb and verify its signature and version. Select **Install** and confirm in your desktop’s deb installer. Keep Ummka open until installation finishes. If you cancel, you can select **Install** again without downloading the package again.

On KDE Plasma, **Install** opens KDE Discover even if Ark normally opens deb files. If Discover is unavailable, you can install the package manually with the command above.

If an archive manager opens, use the [terminal instructions](#install-or-update).

The Ummka APT repository is in testing. The official address and signing key are pending. Installing the DEB does not add a package source. You can keep using GitHub without connecting APT. Releases through 0.1.55 always check GitHub in the app, even after you connect the source.

In a release with in-app APT support, connecting the repository switches the next check to APT. If setup is incomplete, Ummka shows the problem and keeps the GitHub installer disabled. If you connect or disconnect the source with a card open, check again and confirm the new offer.

When setup is available, follow the instructions in the official release and verify the signing key fingerprint. Keep your existing installation. APT can upgrade an older `ummka:amd64` package to the next higher version. On MX Linux 25.3 Xfce, use only the system update and restart. In-app APT updates are outside the scope of support on MX.

- **System update.** Run `sudo apt update && sudo apt upgrade`. This upgrades all eligible packages. Leave Ummka running. It checks for a replacement when you return to its window and periodically while visible.
- **Ummka only, in releases with in-app APT enabled.** Ummka checks the repository at startup and once a day while visible. For a manual check, choose **Settings → Application → Version and updates → Check now**. Select **Update** here or in the update card. Confirm in the system dialog if prompted. APT downloads Ummka and any required dependencies. Keep Ummka open while it checks, downloads and installs the update. If the offer changes, review the new version before selecting **Update** again.

If the APT server is unreachable, choose **Check GitHub** to look for a release. Review its version before choosing **Update from GitHub**. If APT already offered a version but could not download Ummka, choose **Update from GitHub** to get that exact package. The system may ask you to authorize the new attempt. APT still installs Ummka and its required dependencies. Your next regular check uses APT.

A problem with a dependency, the source settings, permissions or a signature must be resolved first. Ummka never switches sources automatically.

Select **Restart** when Linux confirms the new version. Finish editing any message and send or remove draft attachments if prompted.

#### Troubleshoot APT

Wait for other package managers to finish before retrying. If Ummka is on hold, check with the administrator who set the hold. If a key, signature, source or version fails verification, stop and check the official release instructions. Do not disable verification.

To disconnect, first confirm that `/etc/apt/sources.list.d/ummka.sources`, `/etc/apt/keyrings/ummka.gpg` and `/etc/apt/preferences.d/ummka.pref` belong to the Ummka source. Remove only those files and run `sudo apt update`. Ummka stays installed and checks GitHub next time.

If Ummka reports a permissions problem, ask your administrator to check the source, keyring and preferences files and their parent directories. Ummka requires root ownership and rejects group or public write access, even for the `root` group. This can prevent in-app updates on MX Linux 25.3. Ummka leaves system permissions unchanged. After the administrator verifies the source, you can still update through the system package manager.

On minimal desktops, including some Hyprland sessions, the system dialog needs `pkexec` and an active polkit authentication agent. If authorization is unavailable, you can update from a terminal. After connecting the repository, refresh the indexes and check the candidate version and source.

```sh
sudo apt update
apt-cache policy ummka:amd64
```

If the refresh succeeded and the candidate comes from the expected source, run the following command. Review the proposed changes before confirming.

```sh
sudo apt install --only-upgrade --no-remove --no-install-recommends ummka:amd64
```

If APT reports an interrupted installation, use `dpkg --audit` to identify unfinished packages. Ask your administrator to finish configuring them before retrying. If the result is unclear, check `dpkg-query -W ummka:amd64` and select **Check now** in Ummka.

You can turn off update statistics under **Settings → Application**. This does not affect update checks.

Updates retain your account, local history and drafts. If you used the development preview, sign in once. Your preview data remains in its separate profile.

## Verify the download

For the AppImage, use `ummka-linux-amd64.AppImage` as the filename in this command. With a current GitHub CLI signed in, replace `vX.Y.Z` with the tag shown on the [release page](https://github.com/muxx/ummka/releases/latest).

```sh
gh attestation verify ummka-linux-amd64.deb --repo muxx/ummka \
  --signer-workflow muxx/ummka/.github/workflows/ci.yml --source-ref refs/tags/vX.Y.Z \
  --deny-self-hosted-runners
```
