import {
  type Connection,
  deferred,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { patchOwnProfileFields } from "../mattermost/own-profile-fields.ts";
import * as privateSystem from "./PrivateSystemMessages.tsx";
import {
  checkOutsideMention,
  mentionedPerson,
  secondPerson,
} from "./workspace-private-reply.test-utils.ts";
import {
  design,
  foreign,
  general,
  reply,
  root,
  team,
  userId,
} from "./workspace-thread.test-utils.ts";
import {
  enterSearch,
  mockPointerHit,
} from "./workspace-thread-actions.test-utils.tsx";

test.each([100, 500])(
  "a private answer remains visible at thread scroll offset %i",
  async (offset) => {
    const personal = privateSystem.privateMessages();
    mount(true, true, { privateReplies: personal });
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await thread.findByText(reply.message);
    const pane = thread.getByRole("region", { name: "Replies" });
    let top = offset;
    const height = () =>
      1000 + (pane.querySelector(".private-system-message") ? 100 : 0);
    Object.defineProperties(pane, {
      clientHeight: { value: 500 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, height() - 500);
        },
      },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 390, 500),
    );
    act(() =>
      personal.add({ channelId: general, rootId: root.id }, "Images expanded"),
    );
    expect(within(pane).getByText("Images expanded")).toBeTruthy();
    expect(pane.scrollTop).toBe(offset === 500 ? 600 : offset);
    expect(thread.getAllByText("Images expanded")).toHaveLength(
      offset === 500 ? 1 : 2,
    );
    if (offset === 100) {
      pane.scrollTop = 600;
      fireEvent.scroll(pane);
      expect(thread.getAllByText("Images expanded")).toHaveLength(1);
    }
  },
);

function outsideMentionWorkspace() {
  return mount(true, true, {
    privateReplies: privateSystem.privateMessages(),
    accountEvents: true,
    directoryPermissions: [
      "read_channel_content",
      "manage_public_channel_members",
    ],
    additionalProfiles: [mentionedPerson, secondPerson],
  });
}

test("an outside mention delivered to the open thread uses its own membership address", () =>
  checkOutsideMention(outsideMentionWorkspace(), true));

test.skipIf(isMobile)(
  "an outside mention refreshes the open roster before its next page",
  () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1280);
    return checkOutsideMention(outsideMentionWorkspace(), false);
  },
);

test("the composer preview batches names that occur only in a local draft", async () => {
  const people = ["draft-first", "draft-second"].map((username, index) =>
    channelProfile({ id: String(index + 1).repeat(26), username }),
  );
  const account = mount(true, true, { additionalProfiles: people });
  const input = await screen.findByRole("textbox", { name: /Message #/ });
  fireEvent.change(input, {
    target: { value: "@draft-first @draft-second @draft-first `@code`" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const preview = within(
    await screen.findByRole("region", { name: "Message preview" }),
  );
  expect(
    await preview.findByRole("button", { name: "@draft-second" }),
  ).toBeTruthy();
  expect(preview.getAllByRole("button", { name: "@draft-first" })).toHaveLength(
    2,
  );
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([q]) => q.usernames)
      .filter((q) => q.length),
  ).toEqual([["draft-first", "draft-second"]]);
});

test("thread-only mentions resolve when the channel author batch fails", async () => {
  const author = "v".repeat(26);
  const target = channelProfile({
    id: "t".repeat(26),
    username: "visible-user",
  });
  const account = mount(true, true, {
    rootAuthor: author,
    threadRootText: "Review @visible-user",
    additionalProfiles: [target],
  });
  account.refreshSavedProfiles.mockImplementation(
    async ({ ids, usernames }) => {
      if (ids.includes(author))
        throw new ResponseError(new Response(null, { status: 503 }));
      return usernames.includes(target.username) ? [target] : [];
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const pane = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    await within(pane).findByRole("button", { name: "@visible-user" }),
  ).toBeTruthy();
  const queries = account.refreshSavedProfiles.mock.calls.map(
    ([query]) => query,
  );
  expect(queries.some(({ ids }) => ids.includes(author))).toBe(true);
  expect(queries).toContainEqual({ ids: [], usernames: ["visible-user"] });
});

test("published mentions batch signed identities before looking up a group and open the same profile in channel and thread", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
  const message =
    '**@vera**, @ops.team. @vera! @ops.team @here `@code` [@label](https://example.test) name@example.test "first :wave: a@b.test @hidden"@example.test';
  const pendingProfiles = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [vera],
    directoryPermissions: ["use_group_mentions"],
    mentionGroups: ["ops.team"],
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    usernames.length ? pendingProfiles.promise : [],
  );
  account.refreshVisiblePerson.mockResolvedValue(vera);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  await waitFor(() => {
    expect(
      account.refreshSavedProfiles.mock.calls
        .map(([query]) => query.usernames)
        .filter((names) => names.length),
    ).toEqual([["ops.team", "ops.team.", "vera"]]);
  });
  expect(within(row).queryByRole("button", { name: "@vera" })).toBeNull();
  expect(account.searchMentionGroups).not.toHaveBeenCalled();

  await act(async () => pendingProfiles.resolve([vera]));
  const [mention] = await within(row).findAllByRole("button", {
    name: "@vera",
  });
  await waitFor(() =>
    expect(row.querySelectorAll('[data-kind="group"]')).toHaveLength(2),
  );
  for (const group of row.querySelectorAll('[data-kind="group"]')) {
    expect(group.tagName).toBe("SPAN");
    expect(group.hasAttribute("tabindex")).toBe(false);
    expect(group.closest("button, a, [role=button]")).toBeNull();
    fireEvent.click(group);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(row.querySelector('[data-kind="special"]')?.textContent).toBe("@here");
  expect(account.searchMentionGroups.mock.calls.map(([name]) => name)).toEqual([
    "ops.team",
  ]);
  expect(account.readMentionGroupCounts).not.toHaveBeenCalled();
  expect(row.querySelector("a button, button button")).toBeNull();

  mockPointerHit(() => mention);
  const finger = { pointerType: "touch", isPrimary: true };
  fireEvent.pointerDown(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(true);
  fireEvent.pointerCancel(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(false);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  fireEvent.pointerDown(mention, finger);
  fireEvent.pointerUp(mention, finger);
  expect(mention.hasAttribute("data-touch-pressed")).toBe(false);
  fireEvent.click(mention);
  const card = await screen.findByRole("dialog", { name: "Profile" });
  await within(card).findByRole("heading", { level: 3, name: "vera" });
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    vera.id,
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(mention);

  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() =>
    expect(
      within(thread).getAllByRole("button", { name: "@vera" }),
    ).toHaveLength(4),
  );
  const threadMentions = within(thread).getAllByRole("button", {
    name: "@vera",
  });
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toHaveLength(1);
  expect(account.searchMentionGroups).toHaveBeenCalledTimes(1);
  fireEvent.click(threadMentions.at(-1) as HTMLButtonElement);
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
  expect(account.refreshVisiblePerson.mock.calls.map(([id]) => id)).toEqual([
    vera.id,
    vera.id,
  ]);
  await act(() => account.retire());
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test("a mention and the published author show the same literal bot description and local time", async () => {
  const bot = channelProfile({
    id: foreign,
    username: "release-helper",
    botDescription: "Build ready\n**Published** to staging",
    isBot: true,
    timezone: {
      useAutomaticTimezone: "false",
      manualTimezone: "Asia/Kathmandu",
    },
    updateAt: 10,
  });
  const own = channelProfile({
    id: userId,
    username: "reader",
    timezone: {
      useAutomaticTimezone: "false",
      manualTimezone: "Europe/Moscow",
    },
  });
  const account = mount(true, true, {
    contents: { message: "Review @release-helper." },
    rootAuthor: foreign,
    directProfile: bot,
    additionalProfiles: [own],
  });
  account.refreshVisiblePerson.mockResolvedValue(bot);
  const row = (await screen.findByText(/Review/u)).closest("article");
  expect(row).not.toBeNull();
  const post = within(row as HTMLElement);
  const author = await post.findByRole("button", { name: "release-helper" });
  const mention = await post.findByRole("button", { name: "@release-helper" });
  for (const source of [mention, author]) {
    fireEvent.click(source);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const content = within(dialog);
    await content.findByRole("heading", {
      level: 3,
      name: "release-helper Bot",
    });
    const description = dialog.querySelector(".profile-card-description");
    expect(description?.textContent).toBe(
      "Build ready\n**Published** to staging",
    );
    expect(description?.children).toHaveLength(0);
    expect(
      content.getByText("Difference from your time +2 h 45 min").textContent,
    ).toBe("Difference from your time +2 h 45 min");
    expect(dialog.hasAttribute("data-profile-anchor")).toBe(!isMobile);
    expect(content.getByRole("button", { name: "Send message" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(document.activeElement).toBe(source);
  }
  expect(account.refreshVisiblePerson.mock.calls.map(([id]) => id)).toEqual([
    foreign,
    foreign,
  ]);
});

test("a profile stays open when a resize folds its source and returns focus to the disclosure", async () => {
  vi.stubGlobal("innerHeight", 1332);
  vi.stubGlobal("innerWidth", 1500);
  let height = 500;
  const observed = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        observed.set(element, this.callback);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
      disconnect() {}
    },
  );
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("post-body-disclosure-content"))
        return new DOMRect(0, 0, 500, height);
      if (this.classList.contains("post-body-disclosure-viewport"))
        return new DOMRect(0, 0, 500, Math.min(720, height));
      if (this.closest("[data-disclosure-mention]"))
        return new DOMRect(1160, height - 25, 100, 18);
      return original.call(this);
    },
  );
  const bot = channelProfile({
    id: foreign,
    username: "release-helper",
    isBot: true,
  });
  const account = mount(true, true, {
    contents: { message: "Review @release-helper." },
    rootAuthor: foreign,
    directProfile: bot,
  });
  account.refreshVisiblePerson.mockResolvedValue(bot);
  const mention = await screen.findByRole("button", {
    name: "@release-helper",
  });
  const section = mention.closest<HTMLElement>(".post-body-disclosure");
  const content = section?.querySelector(".post-body-disclosure-content");
  if (!section || !content || !observed.has(content))
    throw Error("Missing measured message");
  fireEvent.click(mention);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  height = 1200;
  act(() => observed.get(content)?.());
  const action = within(section).getByRole("button", {
    name: "Show full message",
  });
  action.scrollIntoView = vi.fn();
  expect(section.querySelector("[data-mention-clipped]")).toBeTruthy();
  expect(dialog.contains(document.activeElement)).toBe(true);
  if (!isMobile) {
    expect(parseFloat(dialog.style.left)).toBeGreaterThan(800);
    vi.stubGlobal("innerWidth", 800);
    fireEvent.resize(window);
    expect(
      parseFloat(dialog.style.left) + parseFloat(dialog.style.width),
    ).toBeLessThanOrEqual(800);
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(dialog.isConnected).toBe(false);
  expect(document.activeElement).toBe(action);
});

test.each(["dismiss", "change RID"] as const)(
  "a published mention clears a warm card after a confirmed denial, then %s",
  async (next) => {
    const bot = channelProfile({
      id: foreign,
      username: "release-helper",
      botDescription: "Build ready\nPublished to staging",
      isBot: true,
    });
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      rootAuthor: foreign,
      directProfile: bot,
    });
    const olderRead = deferred<typeof bot>();
    account.refreshVisiblePerson.mockReturnValueOnce(olderRead.promise);
    const mention = await screen.findByRole("button", {
      name: "@release-helper",
    });
    const row = mention.closest("article");
    if (!row) throw Error("Missing published row");
    fireEvent.click(mention);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const card = within(dialog);
    const message = card.getByRole("button", { name: "Send message" });
    expect(dialog.querySelector(".profile-card-description")?.textContent).toBe(
      bot.botDescription,
    );
    message.focus();

    const confirmation = accountProfilesFor(account.lifetime).begin([foreign]);
    act(() => confirmation.publish([foreign], () => undefined, "exact"));
    confirmation.stop();
    expect(dialog.isConnected).toBe(true);
    const unavailable = card.getByRole("heading", {
      name: "Profile unavailable",
    });
    expect(document.activeElement).toBe(unavailable);
    expect(dialog.querySelector(".profile-card-description")).toBeNull();
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => olderRead.resolve(bot));
    expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
      unavailable,
    );
    expect(account.openRecipientConversation).not.toHaveBeenCalled();

    if (next === "dismiss") {
      const literal = within(row).getByText("@release-helper.", {
        exact: true,
      });
      expect(
        within(row).queryByRole("button", { name: "@release-helper" }),
      ).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(document.activeElement).toBe(literal);
      act(() => account.setOnline(false));
      fireEvent.click(literal);
    } else {
      act(() => account.setDirectoryScope({ rid: account.rid + 1 }));
    }
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(account.refreshVisiblePerson).toHaveBeenCalledOnce();
  },
);

test("a denied author card stays open and Escape focuses the anonymous author", async () => {
  const author = channelProfile({
    id: foreign,
    username: "warm-author",
    firstName: "Visible Author",
    position: "Confirmed author description",
    updateAt: 100,
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    directProfile: author,
  });
  const held = deferred<typeof author>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const source = await screen.findByRole("button", { name: "Visible Author" });
  const row = source.closest("article");
  if (!row) throw Error("Missing author row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  await card.findByText(author.position);
  card.getByRole("button", { name: "Send message" }).focus();
  const denied = accountProfilesFor(account.lifetime).begin([author.id]);
  act(() => denied.publish([author.id], () => undefined, "exact"));
  denied.stop();
  expect(dialog.isConnected).toBe(true);
  const unavailable = card.getByRole("heading", {
    name: "Profile unavailable",
  });
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByText(author.position)).toBeNull();
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  await act(async () => held.resolve(author));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(within(row).getByText("Unknown user"));
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
});

test("a denied visit remains open when its confirmed account uses a different username", async () => {
  const person = channelProfile({
    id: foreign,
    username: "release-helper",
    position: "Original profile",
    updateAt: 100,
  });
  const account = mount(true, true, {
    rootAuthor: foreign,
    contents: { message: "Review @release-helper." },
    directProfile: person,
  });
  const held = deferred<typeof person>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  const source = await screen.findByRole("button", { name: "@release-helper" });
  const row = source.closest("article");
  if (!row) throw Error("Missing published mention row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  card.getByRole("button", { name: "Send message" }).focus();
  const authors = accountProfilesFor(account.lifetime);
  const denied = authors.begin([person.id]);
  act(() => denied.publish([person.id], () => undefined, "exact"));
  denied.stop();
  const unavailable = await card.findByRole("heading", {
    name: "Profile unavailable",
  });
  const confirmed = authors.begin([person.id]);
  act(() =>
    confirmed.publish(
      [person.id],
      () => ({ ...person, username: "pipeline-builder", updateAt: 200 }),
      "exact",
    ),
  );
  confirmed.stop();
  expect(dialog.isConnected).toBe(true);
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  await act(async () => held.resolve(person));
  fireEvent.keyDown(window, { key: "Escape" });
  const literal = within(row).getByText("@release-helper.", { exact: true });
  expect(document.activeElement).toBe(literal);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(
    within(row).queryByRole("button", { name: "@release-helper" }),
  ).toBeNull();
});

test("losing profile access while copying email keeps focus on the unavailable card", async () => {
  const person = {
    ...channelProfile({ id: foreign, username: "vera", firstName: "Vera" }),
    cardDetails: {
      email: "vera@example.org",
      systemAdmin: false,
      showLastActive: false,
    },
  };
  const account = mount(true, true, {
    contents: { message: "Review @vera." },
    additionalProfiles: [person],
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  fireEvent.click(await screen.findByRole("button", { name: "@vera" }));
  const card = within(await screen.findByRole("dialog", { name: "Profile" }));
  (await card.findByRole("button", { name: "Copy email address" })).focus();
  const read = accountProfilesFor(account.lifetime).begin([person.id]);
  act(() => read.publish([person.id], () => undefined, "exact"));
  read.stop();
  expect(document.activeElement).toBe(
    await card.findByRole("heading", { name: "Profile unavailable" }),
  );
});
test("denying a confirmed mention cannot open a shorter username", async () => {
  const exact = channelProfile({
    id: foreign,
    username: "vera-",
    position: "Only the exact member",
  });
  const shorter = channelProfile({ id: "v".repeat(26), username: "vera" });
  const previous = deferred<typeof exact>();
  const account = mount(true, true, {
    contents: { message: "Review @vera-!" },
    additionalProfiles: [exact, shorter],
  });
  account.refreshVisiblePerson.mockReturnValueOnce(previous.promise);
  const source = await screen.findByRole("button", { name: "@vera-" });
  const row = source.closest("article");
  if (!row) throw Error("Missing published row");
  fireEvent.click(source);
  const dialog = await screen.findByRole("dialog", { name: "Profile" });
  const card = within(dialog);
  await card.findByText("Only the exact member");
  card.getByRole("button", { name: "Send message" }).focus();
  const confirmation = accountProfilesFor(account.lifetime).begin([exact.id]);
  act(() => confirmation.publish([exact.id], () => undefined, "exact"));
  confirmation.stop();

  expect(dialog.isConnected).toBe(true);
  const unavailable = card.getByRole("heading", {
    name: "Profile unavailable",
  });
  expect(document.activeElement).toBe(unavailable);
  expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(card.queryByText("Only the exact member")).toBeNull();
  await act(async () => previous.resolve(exact));
  expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
    unavailable,
  );
  fireEvent.keyDown(window, { key: "Escape" });
  const literal = within(row).getByText("@vera-", { exact: true });
  expect(row.textContent).toContain("@vera-!");
  expect(document.activeElement).toBe(literal);
  expect(within(row).queryByRole("button", { name: /@vera/u })).toBeNull();
  fireEvent.click(literal);
  expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    exact.id,
    expect.any(AbortSignal),
  );
});

test("the self mention uses the existing editor and Back returns to the invoking action", async () => {
  const own = channelProfile({
    id: userId,
    username: "reader",
    firstName: "Morgan",
  });
  const account = mount(true, true, {
    contents: { message: "A note from @reader." },
    additionalProfiles: [own],
  });
  account.refreshVisiblePerson.mockResolvedValue(own);
  account.readOwnProfileEditability.mockResolvedValue({
    id: own.id,
    authService: null,
    username: own.username,
    values: {
      firstName: own.firstName,
      lastName: "",
      nickname: "",
      position: "",
    },
    editability: {
      firstName: "editable",
      lastName: "editable",
      nickname: "editable",
      position: "editable",
    },
  });
  const mention = await screen.findByRole("button", { name: "@reader" });
  fireEvent.click(mention);
  const profile = await screen.findByRole("dialog", { name: "Profile" });
  const edit = within(profile).getByRole("button", { name: "Edit profile" });
  expect(
    within(profile).queryByRole("button", { name: "Send message" }),
  ).toBeNull();
  expect(edit.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(edit);
  const editor = await screen.findByRole("dialog", { name: "Edit profile" });
  const first = within(editor).getByRole("textbox", { name: "First name" });
  await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
  expect(document.activeElement).toBe(edit);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(mention);
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each(["write", "check"] as const)(
  "a self-mention's confirmed %s replaces the old fields before returning from the editor",
  async (confirmation) => {
    const own = channelProfile({
      id: userId,
      username: "reader",
      firstName: "Morgan",
      updateAt: 100,
    });
    const account = mount(true, true, {
      contents: { message: "A note from @reader." },
      directProfile: own,
    });
    const held = deferred<typeof own>();
    account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
    const editable = {
      id: own.id,
      updateAt: 100,
      authService: null,
      username: own.username,
      values: {
        firstName: own.firstName,
        lastName: "",
        nickname: "",
        position: "",
      },
      editability: {
        firstName: "editable",
        lastName: "editable",
        nickname: "editable",
        position: "editable",
      },
    } as const;
    account.readOwnProfileEditability
      .mockResolvedValueOnce(editable)
      .mockResolvedValue({
        ...editable,
        updateAt: 200,
        values: { ...editable.values, firstName: "Taylor" },
      });
    if (confirmation === "check")
      account.patchOwnProfileFields.mockRejectedValueOnce(
        new TypeError("Lost the write reply"),
      );
    else
      account.patchOwnProfileFields.mockResolvedValue({
        id: own.id,
        username: own.username,
        values: { ...editable.values, firstName: "Taylor" },
        updateAt: 200,
      });
    fireEvent.click(
      await screen.findByRole("button", { name: /^@(Morgan|Taylor)$/u }),
    );
    const card = within(await screen.findByRole("dialog", { name: "Profile" }));
    const edit = card.getByRole("button", { name: "Edit profile" });
    await card.findByRole("heading", { name: "Morgan" });
    fireEvent.click(edit);
    const editor = within(
      await screen.findByRole("dialog", { name: "Edit profile" }),
    );
    const first = editor.getByRole("textbox", { name: "First name" });
    await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
    fireEvent.change(first, { target: { value: "Taylor" } });
    await act(async () =>
      fireEvent.click(editor.getByRole("button", { name: "Save" })),
    );
    if (confirmation === "check")
      await act(async () =>
        fireEvent.click(await editor.findByRole("button", { name: "Check" })),
      );
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(card.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    expect(document.activeElement).toBe(edit);
    await act(async () => held.resolve(own));
    expect(card.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    const reopen = deferred<typeof own>();
    account.refreshVisiblePerson.mockReturnValueOnce(reopen.promise);
    fireEvent.click(
      await screen.findByRole("button", { name: /^@(Morgan|Taylor)$/u }),
    );
    const reopened = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    expect(reopened.getByRole("heading", { name: "Taylor" })).toBeTruthy();
    await act(async () =>
      reopen.resolve({ ...own, firstName: "Robin", updateAt: 150 }),
    );
    expect(reopened.getByRole("heading", { name: "Robin" })).toBeTruthy();
    const newer = accountProfilesFor(account.lifetime).begin([own.id]);
    act(() =>
      newer.publish(
        [own.id],
        () => ({ ...own, firstName: "Casey", updateAt: 300 }),
        "exact",
      ),
    );
    newer.stop();
    expect(reopened.getByRole("heading", { name: "Casey" })).toBeTruthy();
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(2);
    expect(account.readOwnProfileEditability).toHaveBeenCalledTimes(
      confirmation === "check" ? 2 : 1,
    );
    expect(account.patchOwnProfileFields).toHaveBeenCalledExactlyOnceWith(
      { firstName: "Taylor" },
      expect.any(AbortSignal),
    );
  },
);

test("a partial own edit receipt preserves omitted fields and clears an explicit empty field", async () => {
  const own = channelProfile({
    id: userId,
    username: "reader",
    firstName: "Morgan",
    lastName: "Reed",
    nickname: "Mori",
    position: "Engineer",
    updateAt: 100,
  });
  const account = mount(true, true, {
    contents: { message: "A note from @reader." },
    directProfile: own,
  });
  const held = deferred<typeof own>();
  account.refreshVisiblePerson.mockReturnValueOnce(held.promise);
  account.readOwnProfileEditability.mockResolvedValue({
    id: own.id,
    updateAt: 100,
    authService: null,
    username: own.username,
    values: {
      firstName: own.firstName,
      lastName: own.lastName,
      nickname: own.nickname,
      position: own.position,
    },
    editability: {
      firstName: "editable",
      lastName: "editable",
      nickname: "editable",
      position: "editable",
    },
  });
  const wire = vi.fn(async () =>
    Response.json({
      id: own.id,
      username: own.username,
      first_name: "Taylor",
      nickname: "",
      update_at: 200,
    }),
  );
  const config = new Configuration({
    basePath: "https://example.test/api/v4",
    fetchApi: wire,
  });
  account.patchOwnProfileFields.mockImplementation((changes, signal) =>
    patchOwnProfileFields(config, own.id, changes, signal),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /^@Morgan Reed$/u }),
  );
  const card = within(await screen.findByRole("dialog", { name: "Profile" }));
  fireEvent.click(card.getByRole("button", { name: "Edit profile" }));
  const editor = within(
    await screen.findByRole("dialog", { name: "Edit profile" }),
  );
  const first = editor.getByRole("textbox", { name: "First name" });
  await waitFor(() => expect(first).toHaveProperty("value", "Morgan"));
  fireEvent.change(first, { target: { value: "Taylor" } });
  fireEvent.change(editor.getByRole("textbox", { name: "Nickname" }), {
    target: { value: "" },
  });
  await act(async () =>
    fireEvent.click(editor.getByRole("button", { name: "Save" })),
  );
  await act(async () => held.resolve(own));
  expect(card.getByRole("heading", { name: "Taylor Reed" })).toBeTruthy();
  expect(
    accountProfilesFor(account.lifetime).select([own.id])().get(own.id),
  ).toMatchObject({
    firstName: "Taylor",
    lastName: "Reed",
    nickname: "",
    position: "Engineer",
    updateAt: 200,
  });
  expect(account.patchOwnProfileFields).toHaveBeenCalledExactlyOnceWith(
    { firstName: "Taylor", nickname: "" },
    expect.any(AbortSignal),
  );
  expect(account.readOwnProfileEditability).toHaveBeenCalledOnce();
  expect(wire).toHaveBeenCalledOnce();
});

test.each([false, true])(
  "a denied mention keeps only its existing card unavailable with a held send=%s",
  async (heldSend) => {
    const person = channelProfile({
      id: "y".repeat(26),
      username: "release-helper",
      position: "Confirmed participant",
      updateAt: 100,
    });
    const fresh = {
      ...person,
      position: "Freshly confirmed participant",
      updateAt: 200,
    };
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      additionalProfiles: [person],
    });
    const older = deferred<typeof person>();
    account.refreshVisiblePerson
      .mockReturnValueOnce(older.promise)
      .mockResolvedValue(fresh);
    const sent =
      deferred<Awaited<ReturnType<Connection["openRecipientConversation"]>>>();
    account.openRecipientConversation
      .mockReturnValueOnce(sent.promise)
      .mockResolvedValue({ kind: "unconfirmed" });
    const source = await screen.findByRole("button", {
      name: "@release-helper",
    });
    source.focus();
    fireEvent.click(source);
    const dialog = await screen.findByRole("dialog", { name: "Profile" });
    const card = within(dialog);
    const action = await card.findByRole("button", { name: "Send message" });
    if (heldSend) {
      fireEvent.click(action);
      expect(account.openRecipientConversation).toHaveBeenCalledOnce();
    }
    const store = accountProfilesFor(account.lifetime);
    const removal = store.begin([person.id]);
    act(() => removal.publish([person.id], () => undefined, "exact"));
    removal.stop();
    const unavailable = await card.findByRole("heading", {
      name: "Profile unavailable",
    });
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    if (heldSend)
      expect(
        account.openRecipientConversation.mock.calls[0]?.[1]?.aborted,
      ).toBe(true);

    const confirmation = store.begin([person.id]);
    act(() => confirmation.publish([person.id], () => fresh, "exact"));
    confirmation.stop();
    const currentSource = await screen.findByRole("button", {
      name: "@release-helper",
    });
    expect(currentSource).not.toBe(source);
    expect(source.isConnected).toBe(false);
    expect(card.getByRole("heading", { name: "Profile unavailable" })).toBe(
      unavailable,
    );
    expect(card.queryByText(fresh.position)).toBeNull();
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => {
      older.resolve(person);
      sent.resolve({ kind: "unconfirmed" });
    });
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(
      heldSend ? 1 : 0,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(document.activeElement).toBe(currentSource);

    fireEvent.click(currentSource);
    const reopened = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    await reopened.findByText(fresh.position);
    const next = reopened.getByRole("button", { name: "Send message" });
    expect(next.hasAttribute("disabled")).toBe(false);
    if (!heldSend) {
      fireEvent.click(next);
      expect(account.openRecipientConversation).toHaveBeenCalledExactlyOnceWith(
        [person.id],
        expect.any(AbortSignal),
      );
    }
  },
);

test.each(["refusal first", "restoration first"] as const)(
  "an open mention retires its pending send after a committed refusal (%s)",
  async (order) => {
    const person = channelProfile({
      id: "y".repeat(26),
      username: "release-helper",
      position: "Confirmed participant",
      updateAt: 100,
    });
    const fresh = {
      ...person,
      position: "Restored participant",
      updateAt: 200,
      nameObservation: "3",
    };
    const account = mount(true, true, {
      contents: { message: "Review @release-helper." },
      additionalProfiles: [person],
    });
    account.refreshVisiblePerson.mockResolvedValue(person);
    const write =
      deferred<Awaited<ReturnType<Connection["openRecipientConversation"]>>>();
    account.openRecipientConversation.mockReturnValueOnce(write.promise);
    const source = await screen.findByRole("button", {
      name: "@release-helper",
    });
    fireEvent.click(source);
    const card = within(await screen.findByRole("dialog", { name: "Profile" }));
    await card.findByText(person.position);
    const action = card.getByRole("button", { name: "Send message" });
    action.focus();
    fireEvent.click(action);
    expect(account.openRecipientConversation).toHaveBeenCalledOnce();
    const signal = account.openRecipientConversation.mock.calls[0][1];
    const store = accountProfilesFor(account.lifetime);
    await act(async () => {
      const denied = store.begin([person.id]);
      const restored = store.begin([person.id]);
      const publishDenial = () => {
        denied.observeVisibility({
          [person.id]: { deniedThrough: "2", grantedThrough: "1" },
        });
        denied.publish([person.id], () => undefined, "exact");
      };
      if (order === "refusal first") publishDenial();
      restored.observeVisibility({
        [person.id]: { deniedThrough: "2", grantedThrough: "3" },
      });
      restored.publish([person.id], () => fresh, "exact");
      if (order === "restoration first") publishDenial();
      restored.stop();
      denied.stop();
    });
    expect(store.confirmed(person.id)).toBe(fresh);
    expect(signal?.aborted).toBe(true);
    const unavailable = card.getByRole("heading", {
      name: "Profile unavailable",
    });
    expect(document.activeElement).toBe(unavailable);
    expect(card.queryByRole("button", { name: "Send message" })).toBeNull();
    await act(async () => write.resolve({ kind: "unconfirmed" }));
    fireEvent.keyDown(window, { key: "Escape" });
    const restored = screen.getByRole("button", { name: "@release-helper" });
    expect(document.activeElement).toBe(restored);
    account.refreshVisiblePerson.mockResolvedValue(fresh);
    fireEvent.click(restored);
    const newCard = within(
      await screen.findByRole("dialog", { name: "Profile" }),
    );
    await newCard.findByText(fresh.position);
    expect(newCard.getByRole("button", { name: "Send message" })).toBeTruthy();
    expect(account.openRecipientConversation).toHaveBeenCalledTimes(1);
  },
);

test("channel and thread wait for a punctuated username before treating it as a special mention", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const person = channelProfile({ id: "h".repeat(26), username: "here-" });
  const message = 'Ask @here- or @all_. Email "first last"@example.test';
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [person],
  });
  account.refreshSavedProfiles.mockImplementation(({ usernames }) =>
    usernames.length ? pending.promise : Promise.resolve([]),
  );
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  const usernameQueries = () =>
    account.refreshSavedProfiles.mock.calls
      .map(([{ usernames }]) => usernames)
      .filter((names) => names.length);
  await waitFor(() =>
    expect(usernameQueries()).toEqual([["all_", "all_.", "here-"]]),
  );
  expect(row.querySelector("[data-kind=special]")).toBeNull();
  expect(within(row).queryByRole("button", { name: "@here-" })).toBeNull();

  await act(async () => pending.resolve([person]));
  expect(
    await within(row).findByRole("button", { name: "@here-" }),
  ).toBeTruthy();
  expect(row.querySelector("[data-kind=special]")?.textContent).toBe("@all");
  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    (await within(thread).findAllByRole("button", { name: "@here-" })).length,
  ).toBeGreaterThan(0);
  expect(thread.querySelector("[data-kind=special]")?.textContent).toBe("@all");
  expect(usernameQueries()).toHaveLength(1);
});

test("a reopened mention uses its signed current owner despite duplicate usernames in history", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const first = channelProfile({ id: "v".repeat(26), username: "vera" });
  const second = channelProfile({
    id: "w".repeat(26),
    username: "vera",
    firstName: "New Vera",
  });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Ask @vera",
    additionalProfiles: [first],
  });
  account.refreshSavedProfiles.mockImplementation(({ usernames }) => {
    if (!usernames.includes("vera")) return Promise.resolve([]);
    const requests = account.refreshSavedProfiles.mock.calls.filter(([query]) =>
      query.usernames.includes("vera"),
    );
    return requests.length === 1 ? Promise.resolve([first]) : pending.promise;
  });
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() =>
    expect(
      account.refreshSavedProfiles.mock.calls.filter(([query]) =>
        query.usernames.includes("vera"),
      ),
    ).toHaveLength(2),
  );
  expect(screen.getByRole("button", { name: "@vera" })).toBeTruthy();
  // Both bodies survive; the alias belongs to the confirmed replacement.
  account.readSavedProfiles.mockImplementation(async ({ ids, usernames }) => ({
    profiles: Object.fromEntries(
      [first, second]
        .filter(
          ({ id }) =>
            ids.includes(id) ||
            (usernames.includes("vera") && id === second.id),
        )
        .map((profile) => [profile.id, profile]),
    ),
    usernames: usernames.includes("vera") ? { vera: second.id } : {},
  }));
  account.refreshVisiblePerson.mockResolvedValue(second);
  await act(async () => pending.resolve([second]));
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const replyRow = await waitFor(() => {
    const row = thread.querySelector(`article[data-post-id="${reply.id}"]`);
    if (!(row instanceof HTMLElement)) throw Error("Missing thread reply");
    return row;
  });
  fireEvent.click(
    await within(replyRow).findByRole("button", { name: "@vera" }),
  );
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      second.id,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    within(replyRow).getByRole("button", { name: "@vera" }),
  );
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([["vera"], ["vera"]]);
});

test("an omitted username rechecks the signed owner by ID when two saved rows share its name", async () => {
  const old = channelProfile({ id: "v".repeat(26), username: "vera" });
  const current = channelProfile({ id: "w".repeat(26), username: "vera" });
  const omission = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Ask @vera",
    additionalProfiles: [old, current],
  });
  account.readSavedProfiles.mockImplementation(async ({ ids, usernames }) => ({
    profiles: Object.fromEntries(
      [old, current]
        .filter(
          ({ id }) =>
            ids.includes(id) ||
            (usernames.includes("vera") && id === current.id),
        )
        .map((profile) => [profile.id, profile]),
    ),
    usernames: usernames.includes("vera") ? { vera: current.id } : {},
  }));
  const usernameReads = () =>
    account.refreshSavedProfiles.mock.calls.filter(([{ usernames }]) =>
      usernames.includes("vera"),
    );
  account.refreshSavedProfiles.mockImplementation(({ usernames }) => {
    if (!usernames.includes("vera")) return Promise.resolve([]);
    return usernameReads().length === 1
      ? Promise.resolve([current])
      : omission.promise;
  });
  account.refreshVisiblePerson.mockResolvedValue(current);
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  await waitFor(() => expect(usernameReads()).toHaveLength(2));
  expect(screen.getByRole("button", { name: "@vera" })).toBeTruthy();
  const preReadCount = account.readSavedProfiles.mock.calls.length;
  await act(async () => omission.resolve([]));
  expect(
    account.readSavedProfiles.mock.calls.slice(preReadCount),
  ).toContainEqual([
    expect.objectContaining({ usernames: expect.arrayContaining(["vera"]) }),
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "@vera" }));
  await screen.findByRole("dialog", { name: "Profile" });
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    current.id,
    expect.any(AbortSignal),
  );
  expect(usernameReads()).toHaveLength(2);
});

test("a thread's longer mention does not open the already known shorter owner while checking", async () => {
  const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
  const exact = channelProfile({ id: "w".repeat(26), username: "vera-" });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  const account = mount(true, true, {
    contents: { message: "Ask @vera" },
    threadRootText: "Exact @vera-",
    additionalProfiles: [vera, exact],
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    usernames.includes("vera-") ? pending.promise : [vera],
  );
  await screen.findByRole("button", { name: "@vera" });
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  await waitFor(() =>
    expect(
      account.refreshSavedProfiles.mock.calls.some(([query]) =>
        query.usernames.includes("vera-"),
      ),
    ).toBe(true),
  );
  const rootRow = thread.querySelector(`[data-post-id="${root.id}"]`);
  if (!(rootRow instanceof HTMLElement)) throw Error("Missing thread root");
  expect(within(rootRow).queryByRole("button", { name: "@vera" })).toBeNull();
  expect(rootRow.textContent).toContain("Exact @vera-");
  account.refreshVisiblePerson.mockResolvedValue(exact);
  await act(async () => pending.resolve([exact]));
  fireEvent.click(
    await within(rootRow).findByRole("button", { name: "@vera-" }),
  );
  await waitFor(() =>
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      exact.id,
      expect.any(AbortSignal),
    ),
  );
});

test.each(["denied", "refused"] as const)(
  "retains plain group text when the published group lookup is %s",
  async (status) => {
    const account = mount(true, true, {
      contents: { message: "Ask @ops." },
      mentionGroups: ["ops"],
      directoryPermissions: status === "refused" ? ["use_group_mentions"] : [],
    });
    account.searchMentionGroups.mockRejectedValue(
      new ResponseError(new Response(null, { status: 403 })),
    );
    const row = await screen.findByText(
      (_, el) => el?.tagName === "P" && el.textContent === "Ask @ops.",
    );
    await waitFor(() =>
      expect(
        account.refreshSavedProfiles.mock.calls.some(([query]) =>
          query.usernames.includes("ops"),
        ),
      ).toBe(true),
    );
    if (status === "refused")
      await waitFor(() =>
        expect(account.searchMentionGroups).toHaveBeenCalledOnce(),
      );
    else expect(account.searchMentionGroups).not.toHaveBeenCalled();
    expect(row.querySelector("button, [data-kind=group]")).toBeNull();
    expect(account.readMentionGroupCounts).not.toHaveBeenCalled();
  },
);

test("a direct search suggestion uses the known partner name before searching", async () => {
  const partner = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Vera Visible",
  });
  const account = mount(true, true, {
    directProfile: partner,
    contents: { message: "Ask @vera" },
  });
  await screen.findByRole("button", { name: "@Vera Visible" });
  const id = "d".repeat(26);
  account.readSearchChannels.mockResolvedValue([
    {
      id,
      teamId: "",
      kind: "D",
      name: userId + "__" + partner.id,
      displayName: "vera",
      deleteAt: 0,
    },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const dialog = within(await screen.findByRole("dialog"));
  const input = dialog.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(input, { target: { value: "in:v" } });
  fireEvent.click(await dialog.findByRole("option", { name: "Vera Visible" }));
  expect(input.value).toBe("in:" + id + " ");
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("the search result keeps one action with the confirmed display name, and highlights the authored login", async () => {
  const vera = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Vera Visible",
  });
  const message = "**@vera**, @unknown: winter release";
  const account = mount(true, true, {
    contents: { message },
    directProfile: vera,
  });
  account.readPostSearchPage.mockResolvedValue({
    items: [{ id: root.id, channelId: general, userId, message, cards: [] }],
    isEnd: true,
    firstInaccessiblePostTime: 0,
    matches: { [root.id]: ["vera"] },
  });
  expect(
    await screen.findByRole("button", { name: "@Vera Visible" }),
  ).toBeTruthy();
  const { panel } = await enterSearch();
  const result = await within(panel).findByRole("button", {
    name: /@Vera Visible, @unknown: winter release/,
  });
  const row = result.closest("li");
  if (!row) throw Error("Missing message result row");
  expect([...row.querySelectorAll("button, a, [tabindex]")]).toEqual([result]);
  expect(row.querySelector("mark")?.textContent).toBe("@Vera Visible");
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([["unknown", "vera"]]);
});

test("a published mention opens only the account confirmed after reconnect", async () => {
  const previous = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    firstName: "Previous Vera",
  });
  const current = channelProfile({
    id: "n".repeat(26),
    username: "vera",
    firstName: "Current Vera",
  });
  const pending = deferred<ReturnType<typeof channelProfile>[]>();
  let matches = 0;
  const account = mount(true, true, {
    contents: { message: "Ask **@vera**." },
    directProfile: previous,
  });
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) => {
    if (!usernames.includes("vera")) return [];
    return ++matches === 1 ? [previous] : pending.promise;
  });
  expect(
    await screen.findByRole("button", { name: "@Previous Vera" }),
  ).toBeTruthy();
  await act(() => account.setOnline(false));
  expect(screen.getByText("@Previous Vera")).toBeTruthy();
  const offlineButton = screen.queryByRole("button", {
    name: "@Previous Vera",
  });
  await act(() => account.setOnline(true));
  await waitFor(() => expect(matches).toBe(2));
  expect(screen.queryByRole("button", { name: /Vera/ })).toBeNull();
  expect(offlineButton).toBeNull();
  expect(screen.getByText("@vera")).toBeTruthy();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();

  account.readSavedProfiles.mockResolvedValue({
    profiles: { [current.id]: current },
    usernames: { vera: current.id },
  });
  account.refreshVisiblePerson.mockResolvedValue(current);
  await act(async () => pending.resolve([current]));
  fireEvent.click(await screen.findByRole("button", { name: "@Current Vera" }));
  expect(await screen.findByRole("dialog", { name: "Profile" })).toBeTruthy();
  expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
    current.id,
    expect.any(AbortSignal),
  );
});

test("an omitted shared-DM profile stays linked in the channel and thread until exact refusal", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const bot = channelProfile({
    id: "v".repeat(26),
    username: "fixture-bot",
    firstName: "Fixture Bot",
    isBot: true,
  });
  const message = "Ask @fixture-bot and @unknown";
  const account = mount(true, true, {
    contents: { message },
    threadRootText: message,
    additionalProfiles: [bot],
  });
  account.refreshSavedProfiles.mockResolvedValue([]);
  account.refreshVisiblePerson.mockResolvedValue(null);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  const row = opener.closest("article");
  if (!row) throw Error("Missing published row");
  await within(row).findByRole("button", { name: "@fixture-bot" });
  expect(within(row).queryByRole("button", { name: "@unknown" })).toBeNull();
  fireEvent.click(opener);
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const mentions = await waitFor(() => {
    const buttons = within(thread).getAllByRole("button", {
      name: "@fixture-bot",
    });
    expect(buttons.length).toBeGreaterThan(1);
    return buttons;
  });
  expect(within(thread).queryByRole("button", { name: "@unknown" })).toBeNull();
  expect(account.refreshVisiblePerson).not.toHaveBeenCalled();
  expect(account.searchMentionGroups).not.toHaveBeenCalled();
  expect(
    account.refreshSavedProfiles.mock.calls
      .map(([query]) => query.usernames)
      .filter((names) => names.length),
  ).toEqual([[bot.username, "unknown"]]);

  fireEvent.click(mentions[0]);
  await waitFor(() => {
    expect(account.refreshVisiblePerson).toHaveBeenCalledExactlyOnceWith(
      bot.id,
      expect.any(AbortSignal),
    );
    expect(screen.queryAllByRole("button", { name: "@fixture-bot" })).toEqual(
      [],
    );
  });
  account.unmount();
  const next = mount(true, true, {
    contents: { message },
    viewer: "w".repeat(26),
  });
  await screen.findByText(
    (_, el) => el?.tagName === "P" && el.textContent === message,
  );
  expect(screen.queryByRole("button", { name: "@fixture-bot" })).toBeNull();
  expect(next.refreshVisiblePerson).not.toHaveBeenCalled();
});

test("a cold direct message keeps its initial empty until the profile is available", async () => {
  const account = mount(true, false, { direct: "D" });
  const sidebar = within(
    await screen.findByRole("region", { name: "Channel categories" }),
  );
  const cold = sidebar.getByRole("button", {
    name: "Direct message",
    current: "page",
  });
  const initial = cold.querySelector(".sidebar-conversation-row__initial");
  expect(initial?.textContent).toBe("");
  expect(account.refreshSavedProfiles).not.toHaveBeenCalled();

  const peer = "v".repeat(26);
  const profile = channelProfile({ id: peer, username: "vera" });
  account.readSavedProfiles.mockResolvedValue({
    profiles: { [peer]: profile },
    usernames: { vera: peer },
  });
  account.refreshSavedProfiles.mockImplementation(async ({ ids }) =>
    ids.includes(peer) ? [profile] : [],
  );
  account.setOnline(true);
  expect(
    await sidebar.findByRole("button", { name: "vera", current: "page" }),
  ).toBe(cold);
  expect(initial?.textContent).toBe("V");
});

test.each([
  ["alice", "Smith", "A"],
  ["🚀", "Smith", "🚀"],
  ["👩🏽‍💻", "Smith", "👩🏽‍💻"],
  ["🇪🇪", "Brown", "🇪🇪"],
  ["ßeta", "", "S"],
  ["e\u0301", "Smith", "E\u0301"],
])(
  "the sidebar shows one complete initial from %s %s",
  async (firstName, lastName, initial) => {
    mount(true, false, {
      direct: "D",
      directProfile: channelProfile({
        id: "v".repeat(26),
        username: "person",
        firstName,
        lastName,
      }),
    });
    const sidebar = within(
      await screen.findByRole("region", { name: "Channel categories" }),
    );
    const row = await sidebar.findByRole("button", {
      name: [firstName, lastName].filter(Boolean).join(" "),
      current: "page",
    });
    expect(
      row.querySelector(".sidebar-conversation-row__initial")?.textContent,
    ).toBe(initial);
  },
);

test("the directory opens from the sidebar, restores the draft on Back and selects the chosen membership", async () => {
  const account = mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "Keep my work" } });
  const trigger = screen.getByRole("button", { name: /^Team menu,/ });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const directory = await screen.findByRole("main", { name: "Directory" });
  expect(
    within(directory).getByRole("region", { name: "My channels" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("textbox", { name: "Message #General…" }),
  ).toBeNull();
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #General…",
      })
    ).value,
  ).toBe("Keep my work");
  expect(account.selectSidebarChannel).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const list = within(await screen.findByRole("list", { name: "My channels" }));
  fireEvent.click(list.getByRole("button", { name: /Design/ }));
  await screen.findByRole("main", { name: "Design" });
  expect(account.selectSidebarChannel).toHaveBeenCalledExactlyOnceWith(
    team.id,
    design,
  );
});

async function chooseMentionChannel(name: string) {
  const trigger = screen.queryByRole("button", { name: "Open channels" });
  if (trigger) fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByRole("main", { name });
}

test("a punctuated person stays clickable when returning before the next username check", async () => {
  const person = channelProfile({ id: "v".repeat(26), username: "vera" });
  const account = mount(true, true, {
    contents: { message: "Ask @vera." },
    additionalProfiles: [person],
  });
  const held = deferred<ReturnType<typeof channelProfile>[]>();
  const lookups = () =>
    account.refreshSavedProfiles.mock.calls.filter(([q]) =>
      q.usernames.includes("vera"),
    );
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    usernames.includes("vera")
      ? lookups().length === 1
        ? [person]
        : held.promise
      : [],
  );
  try {
    await screen.findByRole("button", { name: "@vera" });
    await chooseMentionChannel("Design");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "@vera" })).toBeNull(),
    );
    await chooseMentionChannel("General");
    await waitFor(() => expect(lookups()).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "@vera" })).toBeTruthy();
  } finally {
    await act(async () => held.resolve([person]));
  }
});

test("an active reader reuses verified mentions across channels and rechecks just the changed user", async () => {
  const person = channelProfile({ id: "v".repeat(26), username: "vera" });
  const sam = channelProfile({ id: "s".repeat(26), username: "sam" });
  const account = mount(true, true, {
    accountEvents: true,
    contents: { message: "@sam and @vera." },
    additionalProfiles: [person, sam],
  });
  const reader = account.observeChannelEvents.mock.calls[0][4];
  if (!reader) throw Error("Missing reader");
  act(() => reader(true));
  const names = () =>
    account.refreshSavedProfiles.mock.calls
      .map(([q]) => q.usernames)
      .filter((logins) => logins.length);
  account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
    [person, sam].filter((p) => usernames.includes(p.username)),
  );
  await screen.findByRole("button", { name: "@vera" });
  await chooseMentionChannel("Design");
  await chooseMentionChannel("General");
  await screen.findByRole("button", { name: "@vera" });
  await act(async () =>
    account.deliverAccountNotice({
      kind: "profileChanged",
      userId: "z".repeat(26),
      username: "unrelated",
    }),
  );
  expect(names()).toEqual([["sam", "vera", "vera."]]);
  await act(async () =>
    account.deliverAccountNotice({
      kind: "profileChanged",
      userId: person.id,
      username: "vera",
    }),
  );
  await waitFor(() =>
    expect(names()).toEqual([
      ["sam", "vera", "vera."],
      ["vera", "vera."],
    ]),
  );
  await screen.findByRole("button", { name: "@vera" });
  act(() => reader(false));
  act(() => reader(true));
  await waitFor(() => expect(names().at(-1)).toEqual(["sam", "vera", "vera."]));
  await screen.findByRole("button", { name: "@vera" });
});

test.each([
  { hidden: true, source: "directory" },
  { hidden: false, source: "directory" },
  { hidden: true, source: "membership" },
  { hidden: false, source: "membership" },
])(
  "a newly visible account can claim the longer punctuated name ($source, hidden $hidden)",
  async ({ hidden, source }) => {
    const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
    const longer = channelProfile({ id: "p".repeat(26), username: "vera." });
    const account = mount(true, true, {
      accountEvents: true,
      contents: { message: "Ask @vera." },
      additionalProfiles: [vera],
    });
    const reader = account.observeChannelEvents.mock.calls[0][4];
    if (!reader) throw Error("Missing reader");
    act(() => reader(true));
    account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
      usernames.includes("vera") ? [vera] : [],
    );
    await screen.findByRole("button", { name: "@vera" });
    if (hidden) await chooseMentionChannel("Design");
    account.refreshSavedProfiles.mockImplementation(async ({ usernames }) => {
      if (!usernames.includes("vera.")) return [];
      account.readSavedProfiles.mockResolvedValue({
        profiles: { [vera.id]: vera, [longer.id]: longer },
        usernames: { vera: vera.id, "vera.": longer.id },
        ownershipRevision: "3",
      });
      return [longer];
    });
    const batches = () =>
      account.refreshSavedProfiles.mock.calls
        .map(([q]) => q.usernames)
        .filter((names) => names.length);
    await act(async () => {
      if (source === "directory")
        await account.deliverAccountNotice({ kind: "directoryExpanded" });
      else {
        const audience = account.observeChannelEvents.mock.calls[0][3];
        if (!audience) throw Error("Missing membership observer");
        audience({ kind: "membership", channelId: "c".repeat(26) });
      }
    });
    if (hidden) {
      expect(batches()).toEqual([["vera", "vera."]]);
      await chooseMentionChannel("General");
    }
    await screen.findByRole("button", { name: "@vera." });
    expect(batches()).toEqual([["vera", "vera."], ["vera."]]);
  },
);

test.each([
  { hidden: false, team: false },
  { hidden: true, team: false },
  { hidden: true, team: true },
])(
  "a departing peer loses only their own mention until confirmed (hidden $hidden, team $team)",
  async ({ hidden, team }) => {
    const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
    const sam = channelProfile({ id: "s".repeat(26), username: "sam" });
    const account = mount(true, true, {
      accountEvents: true,
      contents: { message: "@sam and @vera" },
      additionalProfiles: [vera, sam],
    });
    const [, , , audience, reader] = account.observeChannelEvents.mock.calls[0];
    if (!reader || !audience) throw Error("Missing membership observer");
    act(() => reader(true));
    account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
      [vera, sam].filter((p) => usernames.includes(p.username)),
    );
    await screen.findByRole("button", { name: "@vera" });
    if (hidden) await chooseMentionChannel("Design");
    account.refreshSavedProfiles.mockResolvedValue([]);
    const batches = () =>
      account.refreshSavedProfiles.mock.calls
        .map(([q]) => q.usernames)
        .filter((names) => names.length);
    act(() =>
      audience(
        team
          ? {
              kind: "teamDeparture",
              teamId: "t".repeat(26),
              own: false,
              departedUserId: vera.id,
            }
          : {
              kind: "membership",
              channelId: "c".repeat(26),
              departedUserId: vera.id,
            },
      ),
    );
    if (hidden) {
      expect(batches()).toEqual([["sam", "vera"]]);
      await chooseMentionChannel("General");
    }
    await waitFor(() => expect(batches()).toEqual([["sam", "vera"], ["vera"]]));
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull();
    expect(screen.getByRole("button", { name: "@sam" })).toBeTruthy();
  },
);

test.each([true, false])(
  "losing directory access invalidates a verified guest mention (hidden %s)",
  async (hidden) => {
    const guest = channelProfile({
      id: "v".repeat(26),
      username: "vera",
      roles: "system_guest",
    });
    const account = mount(true, true, {
      accountEvents: true,
      contents: { message: "Ask @vera" },
      additionalProfiles: [guest],
    });
    const reader = account.observeChannelEvents.mock.calls[0][4];
    if (!reader) throw Error("Missing reader");
    act(() => reader(true));
    account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
      usernames.includes("vera") ? [guest] : [],
    );
    await screen.findByRole("button", { name: "@vera" });
    if (hidden) await chooseMentionChannel("Design");
    account.refreshSavedProfiles.mockResolvedValue([]);
    await act(async () =>
      account.deliverAccountNotice({ kind: "directoryAccessChanged" }),
    );
    if (hidden) await chooseMentionChannel("General");
    await waitFor(() =>
      expect(
        account.refreshSavedProfiles.mock.calls.filter(([q]) =>
          q.usernames.includes("vera"),
        ),
      ).toHaveLength(2),
    );
    expect(screen.queryByRole("button", { name: "@vera" })).toBeNull();
  },
);

test.each(["rename", "departure", "access"])(
  "a retired longer login permits the shorter mention only after signed omission despite the stale saved row (%s)",
  async (source) => {
    const vera = channelProfile({ id: "v".repeat(26), username: "vera" });
    const longer = channelProfile({ id: "p".repeat(26), username: "vera." });
    const account = mount(true, true, {
      accountEvents: true,
      contents: { message: "Ask @vera." },
      additionalProfiles: [vera, longer],
    });
    const reader = account.observeChannelEvents.mock.calls[0][4];
    if (!reader) throw Error("Missing reader");
    act(() => reader(true));
    account.refreshSavedProfiles.mockImplementation(async ({ usernames }) =>
      [vera, longer].filter((p) => usernames.includes(p.username)),
    );
    await screen.findByRole("button", { name: "@vera." });
    const held = deferred<(typeof vera)[]>();
    account.refreshSavedProfiles.mockReturnValueOnce(held.promise);
    try {
      if (source === "departure") {
        const audience = account.observeChannelEvents.mock.calls[0][3];
        if (!audience) throw Error("Missing membership observer");
        act(() =>
          audience({
            kind: "membership",
            channelId: "c".repeat(26),
            departedUserId: longer.id,
          }),
        );
      } else if (source === "access") {
        await act(async () =>
          account.deliverAccountNotice({ kind: "directoryAccessChanged" }),
        );
      } else
        await act(async () =>
          account.deliverAccountNotice({
            kind: "profileChanged",
            userId: longer.id,
            username: "newname",
          }),
        );
      await waitFor(() =>
        expect(
          account.refreshSavedProfiles.mock.calls.filter(([q]) =>
            q.usernames.includes("vera."),
          ),
        ).toHaveLength(2),
      );
      expect(screen.queryByRole("button", { name: "@vera" })).toBeNull();
      expect(screen.queryByRole("button", { name: "@vera." })).toBeNull();
      await act(async () => held.resolve(source === "access" ? [vera] : []));
      await screen.findByRole("button", { name: "@vera" });
      expect(screen.queryByRole("button", { name: "@vera." })).toBeNull();
    } finally {
      await act(async () => held.resolve([]));
    }
  },
);
