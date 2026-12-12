# Set up a self-hosted Mattermost server

For standard HTTPS links that open Ummka directly, see [App Links](app-links.md).

## Sign in with GitLab

First, open your Mattermost server in a browser and try the **GitLab** button. Your administrator may have given it a different label. If it works, your server already trusts GitLab. Ask your Mattermost administrator to allow the return to Ummka as described below. One setting covers macOS, Android and Linux.

On Linux with Mattermost 10.10.3, enter the server address in Ummka and choose **Sign in with GitLab**. GitLab opens in a separate window. Enter your GitLab password there and, if asked, the one-time code from your authenticator app. After GitLab returns you to Mattermost, select the return link on that page to finish signing in to Ummka. Closing the window cancels sign-in. Each attempt starts a fresh GitLab session. **Passkeys and hardware security keys (FIDO2) are unavailable in this window.** If your organization requires a key, open Mattermost in your usual browser. Other Mattermost versions in the Linux preview support password sign-in when the server offers it.

If you close the window on the final Mattermost page before selecting the link, Ummka cancels sign-in. Mattermost has already created a session. It expires according to your server's mobile session settings. To end it sooner, open Mattermost in a browser and go to [Profile > Security](https://docs.mattermost.com/end-user-guide/preferences/manage-your-security-preferences) to review active sessions.

GitLab may still show its **Passkey** button. To sign in through Ummka, use the password field on that page.

The Mattermost address and the public sign-in addresses used by GitLab or your identity provider must use HTTPS. The Linux desktop must trust their certificates. For an internal certificate authority, install its CA certificate in the desktop trust store. Check the URL configured for GitLab authentication if Ummka reports a connection issue immediately after you choose GitLab.

GitLab sign-in is available in Team Edition 10.10.1. On 12.1.0, Team Edition omits GitLab sign-in and the free Entry plan supports it. [Mattermost edition changes](https://docs.mattermost.com/product-overview/mattermost-v11-changelog)

To set up GitLab sign-in on a supported edition, an administrator registers **Mattermost** as an OAuth application in **GitLab** and enters the application's ID and secret in the Mattermost GitLab authentication settings. On Mattermost 10.10.1, **Enable OAuth 2.0 Service Provider** can stay off for GitLab sign-in. GitLab acts as the provider. [Mattermost's GitLab setup guide](https://docs.mattermost.com/deployment/sso-gitlab)

## Allow the return to Ummka

After browser sign-in, Mattermost uses `io.github.muxx.ummka.auth://callback` to return to the app. A Mattermost administrator makes this change once per server.

If GitLab sign-in already works in Ummka on macOS or Android, the same setting is in place for Linux. Employees do not register their computers or create an OAuth application in Mattermost.

1. Open the active server configuration with `mmctl config edit`, or edit `config.json` if that file is the configuration source for your deployment.
2. In `NativeAppSettings.AppCustomURLSchemes`, append `io.github.muxx.ummka.auth://`. Keep every existing entry. With the Mattermost 10.10.1 defaults the array becomes:

   ```json
   ["mmauth://", "mmauthbeta://", "io.github.muxx.ummka.auth://"]
   ```
3. Apply the configuration using your deployment's usual process. Retry the provider button in ummka.

If your deployment manages this setting through the environment, update `MM_NATIVEAPPSETTINGS_APPCUSTOMURLSCHEMES` in the deployment configuration and restart the affected Mattermost instances. Mattermost 10.10.1 reads the entries as **space-separated** strings. For the default entries plus ummka:

```yaml
MM_NATIVEAPPSETTINGS_APPCUSTOMURLSCHEMES: "mmauth:// mmauthbeta:// io.github.muxx.ummka.auth://"
```

### Recognize this error

A Mattermost page saying **Invalid custom url scheme has been provided** means the server rejected the return address before opening the SSO provider. In the 10.10.1 System Console the similarly named **Custom URL Schemes** field controls clickable schemes in messages. Browser sign-in uses the separate native-app setting above. [Native defaults](https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/config.go#L306-L308) · [SSO handler](https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/web/oauth.go#L465-L478) · [System Console setting](https://github.com/mattermost/mattermost/blob/v10.10.1/webapp/channels/src/components/admin_console/admin_definition.tsx#L3165-L3172) · [Environment parsing](https://github.com/mattermost/mattermost/blob/v10.10.1/server/config/environment.go#L73-L80)

## Linux browser sign-in prototype

These settings apply only to the Linux prototype. In the prototype tested on Mattermost Entry 12.1.0, **Mattermost** also acts as an OAuth provider for **Ummka**. After GitLab signs the user in, the browser returns a one-time code to Ummka on a local port.

For that prototype, the administrator enabled **Enable OAuth 2.0 Service Provider** and **Enable OAuth 2.0 Dynamic Client Registration** under **System Console > Integrations > Integration Management**. The **DCR Redirect URI Allowlist** included `http://127.0.0.1:*/auth/callback`. The wildcard lets Ummka choose a free port on the user's computer. [Mattermost's OAuth client registration guide](https://docs.mattermost.com/developers/integrate/apps/authentication/oauth2)

## Open links in Ummka

To link to a conversation or message from another app or an internal web page, replace `https://` in the Mattermost link with `ummka://`. For example, `https://chat.example.com/mm/team/channels/town-square` becomes `ummka://chat.example.com/mm/team/channels/town-square`. Preserve the installation path and any explicit port. Use links without query parameters or fragments.

The scheme works on macOS, Android and the Linux package built with `make package-linux-preview-with-links`. It requires no `/.well-known` files or changes to Mattermost's sign-in settings. A custom **Open in Ummka** button can use these links directly.
