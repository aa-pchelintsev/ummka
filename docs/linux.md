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

Use the [x86-64 Debian package](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.deb) on Ubuntu 24.04 or 26.04, Linux Mint 22 Cinnamon, or Linux Mint 22.3 MATE. Apply system updates first, including WebKitGTK. The package is for Intel and AMD PCs. This release does not include an ARM build.

### Install or update

If Ummka reports that a previous package installation was interrupted, wait for other package managers to finish. Open a terminal and run `sudo dpkg --configure -a` to finish configuring all unpacked packages on the system. Follow any prompts. If the command succeeds, return to Ummka and select **Retry installation**. If it fails, resolve the error shown in the terminal before retrying.

If a package server reports **404 Not Found**, refresh the package list in your system’s update manager or run `sudo apt update`, then select **Retry installation**.

If you already saved the package, use that file. To save the verified package from Ummka, choose **Save .deb…** and select a folder. If you do not have the package and Ummka cannot save it, download the [latest Debian package](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.deb). Open a terminal in that folder and run the following command. Use the actual filename if it differs.

```sh
sudo apt install ./ummka-linux-amd64.deb
```

Open **Ummka** from the applications menu as your normal user. Keep your desktop keyring unlocked to sign in and restore your account. On a minimal desktop without a Secret Service provider, install `gnome-keyring` and unlock the login keyring. See [GitLab sign-in and the server setting](server-setup.md#sign-in-with-gitlab) for supported login methods and security key limitations.

### Get updates

If you use 0.1.42 or earlier, quit Ummka and install the new deb once using the command above. This does not add an APT repository.

Ummka checks GitHub at startup and once a day while visible. You can also choose **Settings → Application → Check now**. Select **Download** to fetch the deb and verify its signature and version. Select **Install** and confirm the system’s authorization prompt if it appears. Keep Ummka open until installation finishes. If you cancel, you can retry without downloading the package again.

Ummka uses `pkexec` to start its DEB installer. The installer checks the signature and version again before running `apt-get`. Your desktop session needs a polkit authentication agent to show the password prompt. If authorization fails, follow the [manual installation steps](#install-or-update).

If another application is managing packages, wait until it finishes, then select **Retry**. You can keep using Ummka while you wait. For other installation errors, follow the message in Ummka. After you save the package, **Save .deb…** disappears. Choose **Manual installation instructions** to [install the saved file](#install-or-update) and see APT’s diagnostic output in the terminal. **Retry installation** uses the verified download in memory.

If the signature check fails, download the update again. If the package does not match the announced release, check for updates later. In both cases, Ummka discards the package and disables saving it.

Once Linux confirms the new version, select **Restart**. Finish editing any message and send or remove draft attachments if prompted.

You can turn off update statistics in the same settings. This does not affect update checks.

Updates retain your account, local history and drafts. If you used the development preview, sign in once. Your preview data remains in its separate profile.

## Verify the download

For the AppImage, use `ummka-linux-amd64.AppImage` as the filename in this command. With a current GitHub CLI signed in, replace `vX.Y.Z` with the tag shown on the [release page](https://github.com/muxx/ummka/releases/latest).

```sh
gh attestation verify ummka-linux-amd64.deb --repo muxx/ummka \
  --signer-workflow muxx/ummka/.github/workflows/ci.yml --source-ref refs/tags/vX.Y.Z \
  --deny-self-hosted-runners
```
