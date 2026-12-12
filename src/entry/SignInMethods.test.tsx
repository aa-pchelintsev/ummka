import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { targetPlatform } from "../build-platform";
import { tooltipText } from "../controls/tooltip-text.test-utils.ts";
import {
  cancelBrowserSignIn,
  signInWithBrowser,
} from "../mattermost/browser-sign-in";
import { getDeviceLaunchContext } from "../mattermost/device-launch";
import { resolveHistoryReset } from "../mattermost/history-reset";
import { selectStringFields } from "../mattermost/installation-profile";
import {
  dismissPasswordSignIn,
  presentPasswordSignIn,
} from "../mattermost/password-sign-in";
import { explainSignInError, SignInMethods } from "./SignInMethods";
import { sessionText } from "./session-text";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/browser-sign-in", () => ({
  cancelBrowserSignIn: vi.fn(),
  signInWithBrowser: vi.fn(),
}));
vi.mock("../mattermost/password-sign-in", () => ({
  presentPasswordSignIn: vi.fn(),
  dismissPasswordSignIn: vi.fn(),
}));
vi.mock("../mattermost/history-reset", () => ({
  resolveHistoryReset: vi.fn(),
}));
const resolve = vi.mocked(resolveHistoryReset);
vi.mock("../mattermost/device-launch", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
const signIn = vi.mocked(signInWithBrowser);
const cancel = vi.mocked(cancelBrowserSignIn);
const profile = {
  version: "10.10.1",
  serverUrl: "https://chat.example.test/work",
  siteName: "Test server",
  passwordIdentifiers: [],
  guestMagicLink: false,
  ssoProviders: ["gitlab" as const, "google" as const],
};
const restored = {
  status: "ready" as const,
  serverUrl: profile.serverUrl,
  userId: "a".repeat(26),
  installations: [profile.serverUrl],
};
const changed = vi.fn();
function mount() {
  return render(
    <SignInMethods
      language="en"
      profile={profile}
      onAccountChanged={changed}
      onBack={vi.fn()}
    />,
  );
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  resolve.mockReset();
  vi.mocked(getDeviceLaunchContext).mockReset().mockResolvedValue(restored);
  signIn.mockReset();
  cancel.mockReset().mockResolvedValue(true);
  changed.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.appearancePreference;
  delete document.documentElement.dataset.keyboardNavigation;
});
test("renders sign-in methods on WebViews without Intl.ListFormat", () => {
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { ListFormat: { value: undefined } }),
  );
  mount();
  expect(screen.getByText("GitLab")).toBeDefined();
});
const browser = test.skipIf(targetPlatform === "linux");
browser(
  "opens a server-advertised provider and rereads the account after success",
  async () => {
    signIn.mockResolvedValue("a".repeat(26));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    expect(signIn).toHaveBeenCalledWith(
      profile.serverUrl,
      "gitlab",
      expect.any(Function),
      "en",
    );
    await waitFor(() =>
      expect(changed).toHaveBeenCalledExactlyOnceWith({
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        userId: "a".repeat(26),
        sessionReplaced: true,
      }),
    );
  },
);
browser(
  "cancels once after receiving the native request ID and restores keyboard focus",
  async () => {
    let reject!: (reason: unknown) => void;
    signIn.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    const heading = screen.getByRole("heading", {
      name: "Continue in your browser",
    });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText(tooltipText(profile.serverUrl)).textContent).toBe(
      "chat.example.test/work",
    );
    const button = screen
      .getAllByRole("button", { name: "Cancel sign-in" })
      .at(-1);
    if (!button) throw Error("Missing cancel control");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => signIn.mock.calls[0][2]("second-request"));
    expect(cancel.mock.calls).toEqual([["second-request"]]);
    await act(async () => reject({ kind: "browser", cause: "cancelled" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Google" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
browser.each([true, false])(
  "waits for revocation after browser dismissal misses the handoff (confirmed: %s)",
  async (confirmed) => {
    let returnPrompt!: (reason: unknown) => void;
    let finishRevocation!: () => void;
    signIn.mockImplementation(
      () =>
        new Promise((_, reject) => {
          returnPrompt = reject;
        }),
    );
    cancel.mockResolvedValue(false);
    resolve.mockImplementation(
      () =>
        new Promise((done, reject) => {
          finishRevocation = () =>
            confirmed
              ? done({ status: "cancelled" })
              : reject({
                  kind: "failed",
                  reason: "revoke",
                  revocation_confirmed: false,
                });
        }),
    );
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    await act(async () => signIn.mock.calls[0][2]("browser-attempt"));
    fireEvent.click(screen.getByText("Cancel sign-in", { selector: "button" }));
    await act(async () =>
      returnPrompt({
        kind: "reset_required",
        prompt: { rid: 17, username: "anna" },
      }),
    );
    expect(resolve).toHaveBeenCalledExactlyOnceWith(17, false);
    expect(screen.getByRole("status").textContent).toContain(
      "Finishing sign-in",
    );
    await act(async () => finishRevocation());
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Google" }),
    );
    if (confirmed) expect(screen.queryByRole("alert")).toBeNull();
    else
      expect(screen.getByRole("alert").textContent).toContain(
        "hasn’t confirmed",
      );
    expect(changed).not.toHaveBeenCalled();
  },
);
browser.each([
  [{ kind: "browser", cause: "unsupported" }, "supports secure sign-in"],
  [{ kind: "browser", cause: "unavailable" }, "open the system browser"],
  [{ kind: "browser", cause: "busy" }, "in progress"],
  [{ kind: "not_saved", revocation_confirmed: false }, "hasn’t confirmed"],
  [{ kind: "not_saved", revocation_confirmed: true }, "session was closed"],
  [
    { kind: "invalid_response", detail: "private diagnostic" },
    "verify the sign-in",
  ],
  [
    {
      kind: "server",
      error: { message: "User-visible message", detail: "private diagnostic" },
    },
    "User-visible message",
  ],
] as const)("describes a native rejection", async (error, message) => {
  signIn.mockRejectedValue(error);
  mount();
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(message);
  expect(alert.textContent).not.toContain("private diagnostic");
  expect(changed).not.toHaveBeenCalled();
});
browser("a different device selection returns to current context", async () => {
  signIn.mockRejectedValue({ kind: "selection_changed" });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
});
browser(
  "closing the window before the native reservation cancels only the old dialog",
  async () => {
    let finish!: (user: string) => void;
    signIn.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    view.unmount();
    await act(async () => {
      signIn.mock.calls[0][2]("old-request");
      finish("old-user");
    });
    expect(cancel.mock.calls).toEqual([["old-request"]]);
    expect(changed).not.toHaveBeenCalled();
  },
);

const linux = test.skipIf(targetPlatform !== "linux");
const passwordProfile = {
  ...profile,
  passwordIdentifiers: ["email", "username"] as ("email" | "username")[],
};

linux.each([false, true])(
  "Linux explains browser-only sign-in before opening a provider (system link: %s)",
  (fromLink) => {
    const leave = vi.fn();
    render(
      <SignInMethods
        profile={profile}
        language="en"
        onAccountChanged={changed}
        onBack={leave}
        link={fromLink ? { deliveryId: "example", dismiss: leave } : undefined}
      />,
    );
    expect(
      screen.getByText(/This server only allows browser sign-in/),
    ).toBeDefined();
    expect(
      screen.getAllByText("Not yet available in Ummka for Linux"),
    ).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /GitLab|Google/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1 }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: fromLink ? "Don’t open this link" : "Cancel",
      }),
    );
    expect(leave).toHaveBeenCalledOnce();
    expect(signIn).not.toHaveBeenCalled();
  },
);
linux("Linux focuses password sign-in on a mixed-method server", () => {
  render(
    <SignInMethods
      profile={{ ...profile, passwordIdentifiers: ["email"] }}
      language="en"
      onAccountChanged={changed}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Email" }),
  );
  expect(
    screen.queryByText(/This server only allows browser sign-in/),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "GitLab" })).toBeNull();
});
linux(
  "Linux password method starts one native form and opens its saved account",
  async () => {
    document.documentElement.dataset.appearance = "dark";
    document.documentElement.dataset.appearancePreference = "dark";
    const present = vi.mocked(presentPasswordSignIn);
    let finish!: (value: {
      status: "signed_in";
      user_id: string;
      keyboard_navigation: boolean;
    }) => void;
    present.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    const button = screen.getByRole("button", { name: "Email or username" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(present).toHaveBeenCalledExactlyOnceWith(
      {
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        loginLabel: "Email or username",
        appearance: "dark",
        highContrast: false,
        keyboardNavigation: false,
        language: "en",
        passwordIdentifiers: ["email", "username"],
      },
      expect.any(Function),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () =>
      finish({
        status: "signed_in",
        user_id: "signed-user",
        keyboard_navigation: false,
      }),
    );
    expect(changed).toHaveBeenCalledExactlyOnceWith({
      userId: "signed-user",
      serverUrl: profile.serverUrl,
      siteName: profile.siteName,
      sessionReplaced: true,
    });
  },
);

linux(
  "Linux keeps the server's LDAP field name in the method and native form",
  async () => {
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={{
          ...profile,
          passwordIdentifiers: ["username", "ldap"],
          ldapLoginFieldName: "Employee number",
        }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Username or Employee number" }),
    );
    await waitFor(() =>
      expect(present).toHaveBeenLastCalledWith(
        expect.objectContaining({
          loginLabel: "Username or Employee number",
          passwordIdentifiers: ["username", "ldap"],
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux passes an email-only installation profile to the native form",
  async () => {
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={{ ...profile, passwordIdentifiers: ["email"] }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    await waitFor(() =>
      expect(present).toHaveBeenCalledWith(
        expect.objectContaining({
          loginLabel: "Email",
          passwordIdentifiers: ["email"],
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux password form carries keyboard navigation and desktop contrast into GTK",
  async () => {
    document.documentElement.dataset.appearancePreference = "dark";
    document.documentElement.dataset.keyboardNavigation = "";
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("(prefers-contrast: more)"),
    }));
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    await waitFor(() =>
      expect(present).toHaveBeenLastCalledWith(
        expect.objectContaining({
          appearance: "dark",
          highContrast: true,
          keyboardNavigation: true,
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux password Back restores the method and Cancel respects the entry context",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    const back = vi.fn(),
      dismiss = vi.fn();
    const common = {
      profile: passwordProfile,
      language: "en" as const,
      onAccountChanged: changed,
      onBack: back,
    };
    const page = render(<SignInMethods {...common} />);
    const button = screen.getByRole("button", { name: "Email or username" });
    present
      .mockReset()
      .mockResolvedValueOnce({ status: "back", keyboard_navigation: true })
      .mockResolvedValueOnce({ status: "back", keyboard_navigation: false })
      .mockResolvedValue({ status: "cancelled", keyboard_navigation: false });
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(
      document.documentElement.hasAttribute("data-keyboard-navigation"),
    ).toBe(true);
    expect(back).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        document.documentElement.hasAttribute("data-keyboard-navigation"),
      ).toBe(false),
    );
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(back).toHaveBeenCalledOnce());
    page.rerender(<SignInMethods {...common} restored />);
    fireEvent.click(button);
    await screen.findByText("Password sign-in canceled");
    page.rerender(
      <SignInMethods {...common} link={{ deliveryId: "incoming", dismiss }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    await screen.findByText("The message will still open when you sign in.");
    expect(dismiss).not.toHaveBeenCalled();
    expect(back).toHaveBeenCalledOnce();
  },
);

linux(
  "Linux password presentation closes if its owner left before reservation",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    const dismiss = vi.mocked(dismissPasswordSignIn);
    dismiss.mockReset().mockResolvedValue(true);
    present.mockReset().mockImplementation(() => new Promise(() => {}));
    const page = render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    page.unmount();
    present.mock.calls[0][1]("old-native-request");
    expect(dismiss).toHaveBeenCalledExactlyOnceWith("old-native-request");
    expect(changed).not.toHaveBeenCalled();
  },
);

async function openReset() {
  signIn.mockRejectedValue({
    kind: "reset_required",
    prompt: { rid: 17, username: "anna" },
  });
  const result = mount();
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
  await screen.findByRole("heading", { name: "Delete local history?" });
  expect(screen.getByText("@anna")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Cancel" }),
  );
  return result;
}

browser("confirms once using the pending browser login", async () => {
  await openReset();
  let complete!: (result: { status: "signed_in"; user_id: string }) => void;
  resolve.mockImplementation(
    () =>
      new Promise((done) => {
        complete = done;
      }),
  );
  const confirm = screen.getByRole("button", { name: "Delete and sign in" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(17, true);
  complete({ status: "signed_in", user_id: "a".repeat(26) });
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(signIn).toHaveBeenCalledTimes(1);
});

browser("cancels the unpublished login on Escape or unmount", async () => {
  resolve.mockResolvedValue({ status: "cancelled" });
  const view = await openReset();
  fireEvent.keyDown(document, { key: "Escape" });
  await screen.findByRole("button", { name: "GitLab" });
  expect(resolve).toHaveBeenCalledExactlyOnceWith(17, false);
  view.unmount();
  resolve.mockClear();
  (await openReset()).unmount();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(17, false);
  expect(changed).not.toHaveBeenCalled();
});

browser.each([true, false])(
  "restores a superseding account only after Continue (revoked: %s)",
  async (revoked) => {
    resolve.mockResolvedValue({
      status: "superseded",
      user_id: restored.userId,
      username: "anna.north",
      revocation_confirmed: revoked,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    const next = await screen.findByRole("button", { name: "Continue" });
    expect(screen.getByText(/You can continue as/).textContent).toBe(
      "You can continue as @anna.north.",
    );
    expect(document.activeElement).toBe(next);
    if (revoked) expect(screen.queryByRole("alert")).toBeNull();
    else {
      const warning = screen.getByRole("alert");
      expect(warning.textContent).toBe(sessionText.en.resetRevoke);
      expect(next.getAttribute("aria-describedby")).toBe(warning.id);
    }
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(next);
    await waitFor(() =>
      expect(changed).toHaveBeenCalledExactlyOnceWith({
        userId: restored.userId,
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        restored,
      }),
    );
  },
);

browser(
  "can continue without a username when the server confirms only the account ID",
  async () => {
    resolve.mockResolvedValue({
      status: "superseded",
      user_id: restored.userId,
      username: null,
      revocation_confirmed: true,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    const next = await screen.findByRole("button", { name: "Continue" });
    expect(screen.queryByText(/You can continue as/)).toBeNull();
    expect(next.getAttribute("aria-describedby")).toBeNull();
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    await waitFor(() =>
      expect(changed).toHaveBeenCalledExactlyOnceWith({
        userId: restored.userId,
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        restored,
      }),
    );
  },
);

browser.each([
  { ...restored, userId: "b".repeat(26) },
  { ...restored, serverUrl: "https://other.example.test" },
])(
  "Continue returns to sign-in if its saved identity changed",
  async (current) => {
    vi.mocked(getDeviceLaunchContext).mockResolvedValue(current);
    resolve.mockResolvedValue({
      status: "superseded",
      user_id: restored.userId,
      username: "anna",
      revocation_confirmed: false,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    const alert = await screen.findByText(/The selected account changed/);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("temporary session");
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  },
);
browser(
  "returns to sign-in methods with the logout warning for a different account",
  async () => {
    resolve.mockResolvedValue({
      status: "superseded",
      user_id: null,
      username: null,
      revocation_confirmed: false,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      sessionText.en.resetRevoke,
    );
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.getByRole("button", { name: "GitLab" })).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
  },
);

browser(
  "an expired confirmation asks for a fresh login after a competing reset",
  async () => {
    resolve.mockRejectedValue({
      kind: "failed",
      reason: "verify",
      revocation_confirmed: true,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn’t verify this sign-in with Mattermost. Sign in again.",
    );
    expect(alert.textContent).not.toMatch(/history/i);
    expect(changed).not.toHaveBeenCalled();
  },
);

browser(
  "reports incomplete cleanup separately from an unavailable keyring",
  async () => {
    resolve.mockRejectedValue({
      kind: "failed",
      reason: "cleanup",
      revocation_confirmed: false,
    });
    await openReset();
    fireEvent.click(screen.getByRole("button", { name: "Delete and sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("may already have been deleted");
    expect(alert.textContent).toContain("temporary session");
    expect(changed).not.toHaveBeenCalled();
  },
);

linux(
  "Linux returns to the password form with the login after cancellation or a locked keyring",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    present.mockReset();
    const reset = {
      status: "reset_required",
      prompt: { rid: 18, username: "anna" },
      login: "anna@example.test",
      keyboard_navigation: true,
    } as const;
    present
      .mockResolvedValueOnce(reset)
      .mockResolvedValueOnce(reset)
      .mockImplementation(() => new Promise(() => {}));
    resolve
      .mockResolvedValueOnce({ status: "cancelled" })
      .mockRejectedValueOnce({
        kind: "failed",
        reason: "keyring",
        revocation_confirmed: true,
      });
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(present).toHaveBeenCalledTimes(2));
    expect(present.mock.calls[1][0].initialLogin).toBe("anna@example.test");
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete and sign in" }),
    );
    await waitFor(() => expect(present).toHaveBeenCalledTimes(3));
    expect(present.mock.calls[2][0]).toMatchObject({
      initialLogin: "anna@example.test",
      initialMessage: expect.stringContaining("Unlock"),
    });
    expect(changed).not.toHaveBeenCalled();
  },
);

linux(
  "Linux keeps the username and warns in the password form when cancellation cannot confirm revocation",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    present
      .mockReset()
      .mockResolvedValueOnce({
        status: "reset_required",
        prompt: { rid: 32, username: "anna" },
        login: "anna@example.test",
        keyboard_navigation: true,
      })
      .mockRejectedValueOnce({ kind: "unavailable" });
    resolve.mockRejectedValueOnce({
      kind: "failed",
      reason: "revoke",
      revocation_confirmed: false,
    });
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    await screen.findByRole("heading", { name: "Delete local history?" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(present).toHaveBeenCalledTimes(2));
    expect(present.mock.calls[1][0]).toMatchObject({
      initialLogin: "anna@example.test",
      initialMessage: expect.stringContaining("temporary session"),
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("temporary session");
    expect(alert.textContent).toContain("password sign-in");
    expect(resolve).toHaveBeenCalledExactlyOnceWith(32, false);
    expect(changed).not.toHaveBeenCalled();
  },
);

linux.each([true, false])(
  "Linux carries GTK keyboard mode %s to the reset prompt",
  async (keyboard) => {
    document.documentElement.toggleAttribute(
      "data-keyboard-navigation",
      !keyboard,
    );
    vi.mocked(presentPasswordSignIn)
      .mockReset()
      .mockResolvedValueOnce({
        status: "reset_required",
        prompt: { rid: 32, username: "anna" },
        login: "anna",
        keyboard_navigation: keyboard,
      });
    resolve.mockResolvedValue({ status: "cancelled" });
    const page = render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Email or username" }),
      );
      const neutral = await screen.findByRole("button", { name: "Cancel" });
      expect(document.activeElement).toBe(neutral);
      expect(
        document.documentElement.hasAttribute("data-keyboard-navigation"),
      ).toBe(keyboard);
    } finally {
      page.unmount();
      document.documentElement.removeAttribute("data-keyboard-navigation");
    }
  },
);

test("reads server sign-in settings and explains a failed reset on older macOS WebKit", () => {
  const hasOwn = Object.hasOwn;
  let fields: Partial<Record<"SiteName", string>>;
  let detail: string;
  try {
    // Limit the simulated engine floor to these synchronous application calls.
    Object.hasOwn = undefined as unknown as typeof Object.hasOwn;
    fields = selectStringFields({ SiteName: "Example" }, ["SiteName"]);
    detail = explainSignInError(
      { kind: "failed", reason: "verify", revocation_confirmed: false },
      sessionText.en,
    );
  } finally {
    Object.hasOwn = hasOwn;
  }
  expect(fields).toEqual({ SiteName: "Example" });
  expect(detail).toBe(
    [sessionText.en.resetVerify, sessionText.en.resetRevoke].join(" "),
  );
});

linux("Linux shows only advertised providers on Mattermost 12.1.0", () => {
  render(
    <SignInMethods
      profile={{
        ...passwordProfile,
        version: "12.1.0",
        ssoProviders: ["google"],
      }}
      language="en"
      onAccountChanged={changed}
    />,
  );
  expect(screen.queryByText(/GitLab/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Email or username" }),
  ).toBeDefined();
});

linux.each([
  ["10.10.3", false],
  ["10.10.3", true],
  ["12.1.0", false],
  ["12.1.0", true],
] as const)(
  "Linux offers GitLab on %s and restores focus after cancellation (GitLab only: %s)",
  async (version, only) => {
    const providers = only ? ["gitlab" as const] : profile.ssoProviders;
    signIn.mockRejectedValue({ kind: "browser", cause: "cancelled" });
    render(
      <SignInMethods
        profile={{ ...profile, version, ssoProviders: providers }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    const button = screen.getByRole("button", { name: /GitLab/i });
    expect(button.getAttribute("aria-describedby")).toBe(
      screen.getByText(/Passkeys and hardware security keys/).id,
    );
    expect(screen.queryByRole("button", { name: "Google" })).toBeNull();
    expect(signIn).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(screen.getByText("Continue in the GitLab window")).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /GitLab/i }),
      ),
    );
    expect(changed).not.toHaveBeenCalled();
  },
);

linux.each([
  [profile.serverUrl, { kind: "browser", cause: "insecure_connection" }],
  [
    "http://chat.example.test",
    { kind: "transport", cause: "cleartext_denied" },
  ],
] as const)(
  "Linux GitLab explains an insecure connection on %s in the active entry language",
  async (serverUrl, error) => {
    signIn.mockRejectedValue(error);
    render(
      <SignInMethods
        profile={{ ...profile, serverUrl, version: "10.10.3" }}
        language="ru"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    expect(signIn).toHaveBeenCalledWith(
      serverUrl,
      "gitlab",
      expect.any(Function),
      "ru",
    );
    expect((await screen.findByRole("alert")).textContent).toContain("HTTPS");
  },
);

linux(
  "Linux GitLab explains a missing Site URL and keeps the method available",
  async () => {
    signIn.mockRejectedValue({ kind: "browser", cause: "invalid_site_url" });
    render(
      <SignInMethods
        profile={{ ...profile, version: "12.1.0" }}
        language="ru"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("администратора");
    expect(alert.textContent).toContain("Site URL");
    expect(
      screen.getByRole("button", { name: "GitLab" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  },
);

linux(
  "Linux GitLab cancels before the window opens and lets the user retry from the same button",
  async () => {
    let stop!: () => void;
    signIn
      .mockImplementationOnce((_server, _provider, started) => {
        started("held-configuration");
        return new Promise((_resolve, reject) => {
          stop = () => reject({ kind: "browser", cause: "cancelled" });
        });
      })
      .mockResolvedValueOnce("a".repeat(26));
    cancel.mockImplementationOnce(async () => {
      stop();
      return true;
    });
    render(
      <SignInMethods
        profile={{ ...profile, version: "10.10.3" }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    const method = () => screen.getByRole("button", { name: "GitLab" });
    fireEvent.click(method());
    const cancelButton = screen
      .getAllByRole("button", { name: "Cancel sign-in" })
      .at(-1);
    if (!cancelButton) throw Error("Missing cancel control");
    fireEvent.click(cancelButton);
    await waitFor(() => expect(document.activeElement).toBe(method()));
    expect(cancel).toHaveBeenCalledWith("held-configuration");
    fireEvent.click(method());
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  },
);
