<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/entry/brand/lockup.svg">
    <img src="src/entry/brand/lockup-light.svg" alt="Ummka" width="240">
  </picture>
</h1>

Mattermost App, the way it should be ♥️

Ummka (`u-mm-ka`, with `MM` for Mattermost) is an alternative client that addresses everyday frustrations with the official apps. We spend a lot of time chatting in Mattermost, so we wanted a fast, easy-to-use app that looks good.

Currently **in alpha**.

## Features

- macOS, Android and Linux alpha releases. iOS and Windows are planned.
- Extremely fast
- A clean, modern, native interface
- Open Mattermost links directly in the app
- Customizable light and dark themes
- Reply to a message or quote part of it in your reply
- Preview images, CSV files, Markdown, and PDFs
- Open Mermaid diagrams in messages and Markdown files

Ummka supports buttons and menus in classic Mattermost attachments. Client-side plugins, interactive dialogs (including those opened by slash commands), and MM Blocks are outside the project scope.

## Installation

- [Download for macOS 14 Sonoma or later (Apple Silicon, ZIP)](https://github.com/muxx/ummka/releases/latest/download/ummka-macos-arm64.zip)
- [Download for Android (ARM64, APK)](https://github.com/muxx/ummka/releases/latest/download/ummka-android-arm64.apk)
- [Download for Linux (x86-64, DEB)](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.deb) · [Install and update on Ubuntu and Linux Mint](docs/linux.md)
- [Download for Linux (x86-64, AppImage)](https://github.com/muxx/ummka/releases/latest/download/ummka-linux-amd64.AppImage) · [Run and update the AppImage](docs/linux.md#appimage)

[Build from source](docs/build-from-source.md)

For GitLab sign-in on macOS, Android and Linux, ask your Mattermost administrator to allow the return to Ummka once per server. Linux supports GitLab on Mattermost 10.10.3 and 12.1.0 with a password and an authenticator code. [Sign-in and server setup](docs/server-setup.md#sign-in-with-gitlab)
