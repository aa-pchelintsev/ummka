import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { marked } from "marked";
import { useRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import {
  mentionableText,
  mentionHandles,
} from "../mattermost/post-mentions.ts";
import * as channelIcons from "./DirectoryChannelIcon.tsx";
import {
  type ComposerCommandSource,
  type ComposerMentionSource,
  useComposerSuggestions,
} from "./use-composer-suggestions.tsx";
import "./workspace-dom.test-utils.ts";

afterEach(cleanup);

const id = (n: number) => String(n).padStart(26, "a");
const person = (
  n: number,
  username: string,
  firstName = "",
  nickname = "",
) => ({
  id: id(n),
  username,
  firstName,
  lastName: "",
  nickname,
  remoteUsername: "",
});
const alice = person(10, "alice", "Алиса");
const bob = person(11, "bob", "", "Боб");
const mallory = person(12, "mallory", "Мэллори");
const design = {
  id: id(20),
  name: "design",
  displayName: "Дизайн",
  source: "custom",
  remoteId: null,
  allowReference: true,
  deleteAt: 0,
};

type Account = ComposerMentionSource["account"];

function source(members = [alice], outside = [bob]) {
  const named = (rows: MentionPerson[], term: string) =>
    rows.filter(({ username }) => username.startsWith(term));
  return {
    teamId: id(2),
    account: {
      readMentionPeople: vi.fn<Account["readMentionPeople"]>(
        async (_team, _channel, term) => ({
          users: named(members, term),
          outOfChannel: named(outside, term),
        }),
      ),
      searchMentionGroups: vi.fn<Account["searchMentionGroups"]>(async () => [
        design,
      ]),
      readAssociatedMentionGroups: vi.fn<
        Account["readAssociatedMentionGroups"]
      >(async () => []),
      readMentionGroupCounts: vi.fn<Account["readMentionGroupCounts"]>(),
    },
    channel: { id: id(1), groupConstrained: false },
    team: { id: id(2), groupConstrained: false },
    groups: { ldapGroups: false, customGroups: true },
    channelPermission: "allowed",
    groupPermission: "allowed",
  } satisfies ComposerMentionSource;
}

const channelRoom = (
  n: number,
  name: string,
  displayName: string,
  kind: "O" | "P" = "O",
  deleteAt = 0,
) => ({
  id: id(n),
  name,
  displayName,
  kind,
  deleteAt,
  purpose: "",
});
const ownRoom = channelRoom(24, "design-review", "Дизайн ревью", "P");
const otherRoom = channelRoom(25, "qa", "QA стенд");
function channelSource() {
  const search = vi
    .fn<NonNullable<ComposerMentionSource["channels"]>["search"]>()
    .mockResolvedValue([ownRoom, otherRoom]);
  return {
    ...source(),
    channels: {
      joined: [ownRoom],
      search,
      canSearch: true,
      delayed: false,
      archives: false,
    },
  };
}

function Editor({
  mentions,
  commands,
  edited,
  complete,
  online = true,
  sessionIssue = () => {},
}: {
  mentions?: ComposerMentionSource;
  commands?: ComposerCommandSource;
  edited?: boolean;
  complete?: (text: string) => void;
  online?: boolean;
  sessionIssue?: (issue: "session" | "unauthorized") => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const suggestions = useComposerSuggestions({
    commands,
    mentions,
    edited,
    location: { channelId: id(1) },
    field,
    language: "ru",
    online,
    enabled: true,
    message,
    change: complete ?? setMessage,
    sessionIssue,
  });
  return (
    <div className={edited ? "own-post-editor" : "draft-box"}>
      {suggestions.panel}
      <textarea
        ref={field}
        aria-label="Сообщение"
        value={message}
        {...suggestions.fieldProps}
        onChange={(event) => {
          suggestions.type(event.currentTarget);
          setMessage(event.currentTarget.value);
        }}
        onSelect={(event) => suggestions.select(event.currentTarget)}
        onCompositionStart={(event) =>
          suggestions.composition(event.currentTarget, true)
        }
        onCompositionEnd={(event) =>
          suggestions.composition(event.currentTarget, false)
        }
        onKeyDown={(event) => {
          suggestions.keyDown(event);
        }}
        onBlur={suggestions.blur}
      />
    </div>
  );
}

const input = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Сообщение" });
function listViewport() {
  const panel = screen.getByRole("listbox").parentElement;
  if (!panel) throw Error("Missing suggestion popup");
  return panel;
}
function typeAt(field: HTMLTextAreaElement, value: string, caret?: number) {
  fireEvent.change(field, { target: { value } });
  if (caret === undefined) return;
  // React derives onSelect from key and pointer events around a caret move.
  field.setSelectionRange(caret, caret);
  fireEvent.keyUp(field, { key: "ArrowLeft" });
}
const options = () => screen.queryAllByRole("option");
const labels = () => options().map((row) => row.getAttribute("aria-label"));
const settle = () =>
  act(() => new Promise((done) => window.setTimeout(done, 200)));

test("a bare @ inside a sentence lists the sections and completes at the caret", async () => {
  const mentions = source();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "Привет @, как дела", 8);
  const list = await screen.findByRole("listbox", {
    name: "Подсказки редактора",
  });
  await waitFor(() => expect(options()).toHaveLength(6));
  expect(
    within(list)
      .getAllByRole("group")
      .map((group) => group.getAttribute("aria-label")),
  ).toEqual(["В канале", "Группы", "Специальные упоминания", "Вне канала"]);
  expect(labels()).toEqual([
    "@alice. Алиса",
    "@design. Дизайн",
    "@here. Уведомит тех, кто в сети",
    "@channel. Уведомит весь канал",
    "@all. Уведомит весь канал",
    "@bob. (Боб)",
  ]);
  expect(mentions.account.readMentionPeople).toHaveBeenCalledExactlyOnceWith(
    id(2),
    id(1),
    "",
    expect.any(AbortSignal),
  );
  expect(mentions.account.searchMentionGroups).toHaveBeenCalledExactlyOnceWith(
    "",
    expect.any(AbortSignal),
  );
  expect(field.getAttribute("aria-activedescendant")).toBe(options()[0].id);

  fireEvent.keyDown(field, { key: "ArrowUp" });
  expect(field.getAttribute("aria-activedescendant")).toBe(options()[5].id);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("Привет @bob , как дела");
  expect(field.selectionStart).toBe(12);
  expect(screen.queryByRole("listbox")).toBeNull();

  typeAt(field, "Привет @bob , как дела @al");
  const row = await screen.findByRole("option", { name: "@alice. Алиса" });
  fireEvent.pointerDown(row);
  fireEvent.click(row);
  expect(field.value).toBe("Привет @bob , как дела @alice ");
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe(field.value.length);
});

test("Enter preserves an edited address with an encoded or internationalized domain", async () => {
  const mentions = source();
  render(<Editor mentions={mentions} edited />);
  const field = input();
  field.focus();
  for (const address of [
    '"two words"@he&#46;re',
    String.raw`first!@he\.re`,
    "first!@he.рф",
    "**First!**@he.рф",
  ]) {
    typeAt(field, address, address.indexOf("@he") + 3);
    await settle();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
    expect(field.value).toBe(address);
  }
  expect(mentions.account.readMentionPeople).not.toHaveBeenCalled();
});

test("code, addresses, IME and commands keep their own input", async () => {
  const mentions = source();
  const commands = {
    teamId: id(2),
    catalog: [{ trigger: "away", autoComplete: true, autoCompleteDesc: "" }],
    read: vi.fn<ComposerCommandSource["read"]>().mockResolvedValue([]),
  };
  const view = render(<Editor mentions={mentions} commands={commands} />);
  const field = input();
  field.focus();
  const read = mentions.account.readMentionPeople;
  typeAt(field, "`@al`", 4);
  typeAt(field, "mail@al");
  typeAt(field, "```\n@al");
  typeAt(field, "/away @al");
  await settle();
  expect(read).not.toHaveBeenCalled();
  fireEvent.compositionStart(field);
  typeAt(field, "@al");
  const aliceOption = await screen.findByRole("option", {
    name: "@alice. Алиса",
  });
  expect(fireEvent.keyDown(field, { key: "Enter", isComposing: true })).toBe(
    true,
  );
  expect(field.value).toBe("@al");
  fireEvent.click(aliceOption);
  fireEvent.compositionEnd(field);
  expect(field.value).toBe("@alice ");
  typeAt(field, "/");
  expect(labels()).toEqual(["/away"]);

  // A saved post edit has no commands, so a leading slash is plain text.
  view.rerender(<Editor mentions={mentions} edited />);
  typeAt(input(), "/away @al");
  await screen.findByRole("option", { name: "@alice. Алиса" });
  typeAt(input(), "/away @");
  await screen.findByRole("option", { name: "@channel. Весь канал" });
  expect(labels()).toContain("@here. Те, кто в сети");
});

test("invite completes people in and outside the channel without running a command", async () => {
  const mentions = source([alice], [person(21, "orpheus", "Орфей")]);
  const commands = {
    teamId: id(2),
    catalog: [{ trigger: "invite", autoComplete: true }],
    read: vi.fn<ComposerCommandSource["read"]>().mockResolvedValue([]),
  };
  render(<Editor mentions={mentions} commands={commands} />);
  const field = input();
  field.focus();
  typeAt(field, "/invite @");
  await waitFor(() =>
    expect(labels()).toEqual(["@alice. Алиса", "@orpheus. Орфей"]),
  );
  typeAt(field, "/invite   @ORP");
  await screen.findByRole("option", { name: "@orpheus. Орфей" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("/invite   @orpheus ");
  expect(screen.queryByRole("option")).toBeNull();
  expect(mentions.account.searchMentionGroups).not.toHaveBeenCalled();
  expect(commands.read).toHaveBeenCalledWith(
    expect.objectContaining({ userInput: "/invite   @ORP" }),
    expect.any(AbortSignal),
  );
  typeAt(
    field,
    "/INVITE   @alice    ＠orpheus ~room",
    "/INVITE   @alice    ＠orp".length,
  );
  fireEvent.click(
    await screen.findByRole("option", { name: "@orpheus. Орфей" }),
  );
  expect(field.value).toBe("/INVITE   @alice    @orpheus ~room");
  expect(field.selectionStart).toBe("/INVITE   @alice    @orpheus ".length);
});

test("server-defined invite arguments take precedence even when a plugin has no command ID", async () => {
  const mentions = source();
  const read = vi
    .fn<ComposerCommandSource["read"]>()
    .mockResolvedValue([{ complete: "invite @alpha", suggestion: "@alpha" }]);
  render(
    <Editor
      mentions={mentions}
      commands={{
        teamId: id(2),
        catalog: [{ id: "", trigger: "invite", autoComplete: true }],
        read,
      }}
    />,
  );
  const field = input();
  field.focus();
  typeAt(field, "/invite @al");
  await screen.findByRole("option", { name: /@alpha/ });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("/invite @alpha ");
  expect(mentions.account.readMentionPeople).not.toHaveBeenCalled();
  read.mockRejectedValueOnce(new Error("offline"));
  typeAt(field, "/invite @bob");
  await waitFor(() =>
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ userInput: "/invite @bob" }),
      expect.any(AbortSignal),
    ),
  );
  await settle();
  expect(mentions.account.readMentionPeople).not.toHaveBeenCalled();
  expect(screen.queryByRole("listbox")).toBeNull();
  const back = vi.fn();
  window.addEventListener("keydown", back);
  try {
    fireEvent.keyDown(field, { key: "Escape" });
    expect(back).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("keydown", back);
  }
});
test("invite keeps outside-channel matches returned for this search only", async () => {
  const mentions = source();
  const read = mentions.account.readMentionPeople;
  read.mockResolvedValueOnce({ users: [], outOfChannel: [alice] });
  const commands = {
    teamId: id(2),
    catalog: null,
    read: vi.fn<ComposerCommandSource["read"]>().mockResolvedValue([]),
  };
  render(<Editor mentions={mentions} commands={commands} />);
  const field = input();
  field.focus();
  typeAt(field, "/invite   @LIC");
  await screen.findByRole("option", { name: "@alice. Алиса" });
  expect(read.mock.calls[0][2]).toBe("lic");
  typeAt(field, "/invite   @bo");
  expect(screen.queryByRole("option", { name: "@alice. Алиса" })).toBeNull();
  await screen.findByRole("option", { name: "@bob. (Боб)" });
});

test("invite yields non-user arguments to command suggestions and ignores a late user search", async () => {
  const mentions = source();
  let resolve!: (value: {
    users: (typeof alice)[];
    outOfChannel: (typeof alice)[];
  }) => void;
  mentions.account.readMentionPeople.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const read = vi
    .fn<ComposerCommandSource["read"]>()
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ complete: "invite ~room", suggestion: "~room" }]);
  render(
    <Editor
      mentions={mentions}
      commands={{ teamId: id(2), catalog: null, read }}
    />,
  );
  const field = input();
  field.focus();
  typeAt(field, "/invite @al");
  await waitFor(() =>
    expect(mentions.account.readMentionPeople).toHaveBeenCalledOnce(),
  );
  typeAt(field, "/invite ~ro");
  await screen.findByRole("option", { name: /~room/ });
  await act(async () => resolve({ users: [alice], outOfChannel: [] }));
  expect(options()).toHaveLength(1);
  expect(options()[0].textContent).toContain("~room");
});

test("a late answer for an old term, channel or policy never reaches the list", async () => {
  const mentions = source([alice, mallory]);
  const read = mentions.account.readMentionPeople;
  let release!: (rows: { users: MentionPerson[]; outOfChannel: [] }) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        release = done;
      }),
  );
  const view = render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@m");
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  const first = read.mock.calls[0][3];
  typeAt(field, "@a");
  expect(first?.aborted).toBe(true);
  await act(async () => release({ users: [mallory], outOfChannel: [] }));
  await screen.findByRole("option", { name: "@alice. Алиса" });
  expect(labels()).toEqual(["@alice. Алиса", "@all. Уведомит весь канал"]);

  // Another channel shares the account but not the earlier people.
  read.mockImplementationOnce(() => new Promise(() => {}));
  const moved = {
    ...mentions,
    channel: { id: id(9), groupConstrained: false },
  };
  view.rerender(<Editor mentions={moved} />);
  expect(labels()).toEqual(["@all. Уведомит весь канал"]);
  await waitFor(() =>
    expect(read).toHaveBeenLastCalledWith(
      id(2),
      id(9),
      "a",
      expect.any(AbortSignal),
    ),
  );

  // Losing a permission removes what it allowed before any new answer.
  view.rerender(
    <Editor mentions={{ ...moved, channelPermission: "denied" }} />,
  );
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("groups follow the permission and a refused read leaves no people", async () => {
  const mentions = source();
  const issue = vi.fn();
  const view = render(
    <Editor
      mentions={{ ...mentions, groupPermission: "denied" }}
      sessionIssue={issue}
    />,
  );
  const field = input();
  field.focus();
  typeAt(field, "@");
  await screen.findByRole("option", { name: "@alice. Алиса" });
  expect(labels()).not.toContain("@design. Дизайн");
  expect(mentions.account.searchMentionGroups).not.toHaveBeenCalled();

  mentions.account.readMentionPeople.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 401 })),
  );
  view.rerender(
    <Editor
      mentions={{ ...mentions, channelPermission: "unknown" }}
      sessionIssue={issue}
    />,
  );
  await waitFor(() => expect(labels()).toEqual(["@design. Дизайн"]));
  expect(issue).toHaveBeenCalledExactlyOnceWith("unauthorized");

  // Offline, only the local special mentions remain and nothing is read.
  view.rerender(<Editor mentions={mentions} online={false} />);
  expect(labels()).toEqual([
    "@here. Уведомит тех, кто в сети",
    "@channel. Уведомит весь канал",
    "@all. Уведомит весь канал",
  ]);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(field.value).toBe("@");
});

test("Enter prefers the typed handle to an earlier segment match in the server response", async () => {
  const mentions = source();
  mentions.account.readMentionPeople.mockResolvedValue({
    users: [person(11, "aa-alex"), person(12, "alex")],
    outOfChannel: [],
  });
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@alex");
  await screen.findByRole("option", { name: "@aa-alex" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "@alex",
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@alex ");
});

test("a delayed substring-only result does not replace @here on Enter", async () => {
  const mentions = source();
  let resolve!: (rows: {
    users: MentionPerson[];
    outOfChannel: MentionPerson[];
  }) => void;
  mentions.account.readMentionPeople.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@her");
  await waitFor(() =>
    expect(mentions.account.readMentionPeople).toHaveBeenCalledOnce(),
  );
  await act(async () =>
    resolve({
      users: [person(11, "fisher")],
      outOfChannel: [person(12, "mother")],
    }),
  );
  expect(labels()).toEqual(["@here. Уведомит тех, кто в сети"]);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@here ");
});

test("the mention search shows first loading, a retryable failure and a confirmed empty result", async () => {
  const mentions = source();
  const read = mentions.account.readMentionPeople;
  read
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ users: [], outOfChannel: [] });
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@zz");
  expect(screen.getByRole("status").textContent).toBe("Ищем адресатов…");
  const button = await screen.findByRole("button", { name: "Повторить" });
  expect(screen.getByRole("status").textContent).toBe(
    "Не удалось загрузить подсказки.",
  );
  fireEvent.keyDown(field, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(document.activeElement).toBe(field);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Адресаты не найдены."),
  );
  expect(read.mock.calls.map((call) => call[2])).toEqual(["zz", "zz"]);
  expect(field.value).toBe("@zz");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.getByRole("status").textContent).toBe("");
});

test("matching options remain selectable while a slow refresh is announced", async () => {
  const mentions = source();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  await screen.findByRole("option", { name: "@alice. Алиса" });
  mentions.account.readMentionPeople.mockReturnValueOnce(new Promise(() => {}));
  typeAt(field, "@a");
  expect(screen.getByRole("status").textContent).toBe("");
  await waitFor(
    () =>
      expect(screen.getByRole("status").textContent).toBe(
        "Обновляем подсказки…",
      ),
    { timeout: 2200 },
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@alice ");
});

test.each([
  ["**", "**"],
  ["_", "_"],
  ["~~", "~~"],
  ["[", "](https://example.test)"],
])(
  "completion keeps the Markdown closing delimiter %s adjacent to the handle",
  async (open, close) => {
    render(<Editor mentions={source()} edited />);
    const field = input();
    field.focus();
    const before = "Hello " + open + "@al";
    typeAt(field, before + close + "!", before.length);
    await screen.findByRole("option", { name: "@alice. Алиса" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("Hello " + open + "@alice" + close + "!");
    expect(screen.queryByRole("listbox")).toBeNull();
  },
);

test("Enter keeps a literal underscore suffix separate from the selected handle", async () => {
  render(<Editor mentions={source()} edited />);
  const field = input();
  field.focus();
  typeAt(field, "Hello @al_notes", "Hello @al".length);
  await screen.findByRole("option", { name: "@alice. Алиса" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("Hello @alice _notes");
});

test.each([
  ["_", "_", "*", "*"],
  ["__hi ", "__", "**hi ", "**"],
  ["> _hi\n> ", "_", "> *hi\n> ", "*"],
  ["___", "___", "***", "***"],
  ["__outer _", "_ tail__", "**outer *", "* tail**"],
  ["_outer __", "__ tail_", "*outer **", "** tail*"],
])(
  "underscore emphasis keeps the complete published handle in %s",
  async (open, close, left, right) => {
    render(<Editor mentions={source([person(13, "alice_")])} edited />);
    const field = input();
    field.focus();
    typeAt(field, open + "@al" + close, open.length + 3);
    await screen.findByRole("option", { name: "@alice_" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe(left + "@alice_" + right);
    const spans = (text: string) => {
      const tags: string[] = [];
      marked.walkTokens(lexPostMarkdown(text), (token) => {
        if (token.type === "strong" || token.type === "em")
          tags.push(token.type);
      });
      return tags;
    };
    expect(spans(field.value)).toEqual(spans(open + "@al" + close));
    expect(
      mentionHandles(mentionableText(field.value)).groupCandidates,
    ).toEqual(["alice_"]);
  },
);

test("an accent-only local member match survives a settled empty refined read", async () => {
  const mentions = source([person(13, "buildbot", "Áron")]);
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  await screen.findByRole("option", { name: "@buildbot. Áron" });
  typeAt(field, "@a");
  await waitFor(() =>
    expect(mentions.account.readMentionPeople.mock.lastCall?.[2]).toBe("a"),
  );
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "@buildbot",
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@buildbot ");
});

test("a space between names retains the matching person throughout refinement", async () => {
  const mentions = source();
  mentions.account.readMentionPeople
    .mockResolvedValueOnce({
      users: [{ ...alice, firstName: "Alice", lastName: "Liddell" }],
      outOfChannel: [],
    })
    .mockReturnValueOnce(new Promise(() => {}));
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@Alice");
  await screen.findByRole("option", { name: "@alice. Alice Liddell" });
  typeAt(field, "@Alice ");
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "@alice",
  );
  typeAt(field, "@Alice L");
  await waitFor(() =>
    expect(mentions.account.readMentionPeople.mock.lastCall?.[2]).toBe(
      "alice l",
    ),
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@alice ");
});

test("a refined search keeps an accented name selected when groups settle first", async () => {
  const alvaro = person(13, "releaselead", "Álvaro");
  const mentions = source([alvaro, mallory]);
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  await screen.findByRole("option", { name: "@design. Дизайн" });
  await screen.findByRole("option", { name: "@mallory. Мэллори" });
  mentions.account.readMentionPeople.mockReturnValueOnce(new Promise(() => {}));
  mentions.account.searchMentionGroups.mockResolvedValueOnce([
    { ...design, name: "art", displayName: "Art" },
  ]);
  typeAt(field, "@a");
  await screen.findByRole("option", { name: "@art. Art" });
  expect(
    screen.queryByRole("option", { name: "@mallory. Мэллори" }),
  ).toBeNull();
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "@releaselead",
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@releaselead ");
});

test("matching groups remain available when a refined people search settles first", async () => {
  const mentions = source();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  await screen.findByRole("option", { name: "@design. Дизайн" });
  mentions.account.searchMentionGroups.mockReturnValueOnce(
    new Promise(() => {}),
  );
  mentions.account.readMentionPeople.mockResolvedValueOnce({
    users: [person(11, "dana")],
    outOfChannel: [],
  });
  typeAt(field, "@d");
  await screen.findByRole("option", { name: "@dana" });
  fireEvent.click(screen.getByRole("option", { name: "@design. Дизайн" }));
  expect(field.value).toBe("@design ");
});

test("incoming people do not change a special mention selected with the keyboard", async () => {
  const mentions = source();
  let resolve!: (value: {
    users: MentionPerson[];
    outOfChannel: MentionPerson[];
  }) => void;
  mentions.account.readMentionPeople.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "@channel",
  );
  await waitFor(() =>
    expect(mentions.account.readMentionPeople).toHaveBeenCalled(),
  );
  const list = listViewport();
  list.getBoundingClientRect = () => new DOMRect(0, 100, 390, 160);
  const channel = screen.getByRole("option", { selected: true });
  channel.getBoundingClientRect = () => new DOMRect(0, 340, 390, 48);
  await act(async () => resolve({ users: [alice], outOfChannel: [bob] }));
  await screen.findByRole("option", { name: "@alice. Алиса" });
  expect(list.scrollTop).toBe(128);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@channel ");
});

test("an inline edit sizes its picker to the history scroller", () => {
  const view = render(
    <div className="channels-conversation">
      <div className="timeline-scroll">
        <Editor mentions={source()} edited />
      </div>
    </div>,
  );
  const field = input();
  const pane = view.container.querySelector<HTMLElement>(
    ".channels-conversation",
  );
  const history = view.container.querySelector<HTMLElement>(".timeline-scroll");
  const editor = view.container.querySelector<HTMLElement>(".own-post-editor");
  if (!pane || !history || !editor) throw Error("Missing inline edit fixture");
  const rect = (y: number, height: number) => new DOMRect(0, y, 390, height);
  pane.getBoundingClientRect = () => rect(0, 700);
  history.getBoundingClientRect = () => rect(50, 260);
  editor.getBoundingClientRect = () => rect(150, 147);
  field.focus();
  typeAt(field, "@");
  const list = listViewport();
  Object.defineProperty(list, "scrollHeight", { value: 240 });
  fireEvent.scroll(history);
  expect(list.dataset.placement).toBeUndefined();
  expect(list.style.getPropertyValue("--draft-command-space")).toBe("96px");
  editor.getBoundingClientRect = () => rect(60, 100);
  fireEvent.scroll(history);
  expect(list.dataset.placement).toBe("below");
  expect(list.style.getPropertyValue("--draft-command-space")).toBe("146px");
});

test("the pending inline picker opens on the side that fits its eventual results", async () => {
  const members = Array.from({ length: 18 }, (_, i) =>
    person(i + 50, "person" + i),
  );
  const mentions = source(members);
  const view = render(
    <div className="channels-conversation">
      <div className="timeline-scroll">
        <Editor mentions={mentions} edited />
      </div>
    </div>,
  );
  const rect = (y: number, height: number) => new DOMRect(0, y, 390, height);
  for (const [selector, y, height] of [
    [".channels-conversation", 0, 500],
    [".timeline-scroll", 50, 345],
    [".own-post-editor", 116, 100],
  ] as const) {
    const element = view.container.querySelector(selector);
    if (!element) throw new Error("Missing " + selector);
    element.getBoundingClientRect = () => rect(y, height);
  }
  const field = input();
  field.focus();
  typeAt(field, "@person");
  const panel = view.container.querySelector<HTMLElement>(
    ".draft-command-popup",
  );
  expect(panel?.dataset.placement).toBe("below");
  await screen.findByRole("option", { name: "@person17" });
  expect(panel?.dataset.placement).toBe("below");
  expect(panel?.style.getPropertyValue("--draft-command-space")).toBe("175px");
});

test("keyboard scrolling keeps any active member below the sticky section heading", async () => {
  render(<Editor mentions={source([alice, mallory])} />);
  const field = input();
  field.focus();
  typeAt(field, "@");
  const second = await screen.findByRole("option", { name: /@mallory/ });
  const list = listViewport();
  const heading = within(list).getByText("В канале");
  list.getBoundingClientRect = () => new DOMRect(0, 100, 390, 160);
  heading.getBoundingClientRect = () => new DOMRect(0, 100, 390, 25);
  second.getBoundingClientRect = () => new DOMRect(0, 100, 390, 48);
  list.scrollTop = 90;
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(field.getAttribute("aria-activedescendant")).toBe(second.id);
  expect(list.scrollTop).toBe(65);
});

test("a full-width trigger accepts a multiword search and the completed handle closes the search", async () => {
  const mentions = source();
  mentions.account.readMentionPeople.mockResolvedValue({
    users: [{ ...alice, lastName: "Лидделл" }],
    outOfChannel: [],
  });
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "＠Алиса Ли");
  await screen.findByRole("option", { name: /@alice/ });
  expect(mentions.account.readMentionPeople.mock.lastCall?.[2]).toBe(
    "алиса ли",
  );
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("@alice ");
  typeAt(field, "@alice привет");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("~ lists joined and other channels and inserts the slug without changing the suffix", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "См. ~ сегодня", 5);
  expect(screen.getByRole("group", { name: "Мои каналы" })).toBeTruthy();
  const others = await screen.findByRole("group", { name: "Другие каналы" });
  expect(mentions.channels.search.mock.lastCall?.slice(0, 2)).toEqual([
    mentions.teamId,
    "",
  ]);
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.click(within(others).getByRole("option", { name: /~qa/ }));
  expect(field.value).toBe("См. ~qa сегодня");
  expect(field.selectionStart).toBe(8);
  expect(document.activeElement).toBe(field);
  expect(screen.queryByRole("listbox")).toBeNull();
});
test("delayed completion respects the threshold and resolves local names across spaces offline", () => {
  const mentions = channelSource();
  mentions.channels.delayed = true;
  render(<Editor mentions={mentions} online={false} edited />);
  const field = input();
  field.focus();
  typeAt(field, "~д");
  expect(screen.queryByRole("listbox")).toBeNull();
  typeAt(field, "~диз    рев  ");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("~design-review ");
  expect(mentions.channels.search).not.toHaveBeenCalled();
});
test.each([
  ['"', '"'],
  ["'", "'"],
  ["«", "»"],
  ["“", "”"],
])(
  "completes a channel inside %s %s and keeps the caret before the quote",
  (open, close) => {
    render(<Editor mentions={channelSource()} online={false} />);
    const field = input();
    field.focus();
    typeAt(field, open + "~диз" + close, 5);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe(open + "~design-review" + close);
    expect(field.selectionStart).toBe(field.value.length - 1);
  },
);
test("punctuated display names match locally and reach the signed directory", async () => {
  const mentions = channelSource();
  const research = channelRoom(31, "research", "R&D");
  mentions.channels.joined.push(research);
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~R&D");
  expect(screen.getByRole("option", { name: /~research/ })).toBeTruthy();
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.slice(0, 2)).toEqual([
      mentions.teamId,
      "r&d",
    ]),
  );
});
test.each(["—", "–", "…"])(
  "preserves the suffix and caret before %s",
  (mark) => {
    render(<Editor mentions={channelSource()} online={false} />);
    const field = input();
    field.focus();
    typeAt(field, "See ~диз" + mark + "next", 8);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("See ~design-review" + mark + "next");
    expect(field.selectionStart).toBe("See ~design-review".length);
  },
);
test("a later person trigger takes over after a channel, including after selection", async () => {
  render(<Editor mentions={channelSource()} />);
  const field = input();
  field.focus();
  typeAt(field, "~диз");
  fireEvent.keyDown(field, { key: "Enter" });
  typeAt(field, field.value + "(@ali");
  fireEvent.click(await screen.findByRole("option", { name: /@alice/ }));
  expect(field.value).toBe("~design-review (@alice ");
  typeAt(field, "See ~qa (@ali");
  expect(await screen.findByRole("option", { name: /@alice/ })).toBeTruthy();
});
test("editing prose before a picked channel keeps the rest of the sentence out of search", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "См. ~диз");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("См. ~design-review ");
  typeAt(field, "См. ~design-review, чтобы");

  for (const prefix of ["См. ещё один пример в ", "В "]) {
    const value = prefix + "~design-review, чтобы";
    fireEvent.change(field, {
      target: {
        value,
        selectionStart: prefix.length,
        selectionEnd: prefix.length,
      },
    });
    for (const caret of [prefix.length + 4, value.length]) {
      typeAt(field, value, caret);
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(field.getAttribute("aria-describedby")).toBeNull();
    }
  }
  typeAt(field, field.value + " продолжить");
  await settle();
  expect(mentions.channels.search).not.toHaveBeenCalled();
  typeAt(field, "В ~design-ops");
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.[1]).toBe("design-ops"),
  );
});

test("prefix edits move a retained dash together with the channel", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "Перейдите в ~диз-next", "Перейдите в ~диз".length);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("Перейдите в ~design-review-next");
  fireEvent.change(field, {
    target: {
      value: "В ~design-review-next",
      selectionStart: 2,
      selectionEnd: 2,
    },
  });
  typeAt(field, field.value, field.value.length);
  typeAt(field, field.value + "word");
  await settle();
  expect(mentions.channels.search).not.toHaveBeenCalled();
  const prefix = "В ~design-review-ops";
  fireEvent.change(field, {
    target: {
      value: prefix + "-nextword",
      selectionStart: prefix.length,
      selectionEnd: prefix.length,
    },
  });
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.[1]).toBe(
      "design-review-ops",
    ),
  );
});

test("inserting text before a picked person keeps the mention completed", async () => {
  const mentions = source();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "@ali");
  fireEvent.click(await screen.findByRole("option", { name: /@alice/ }));
  expect(field.value).toBe("@alice ");
  mentions.account.readMentionPeople.mockClear();
  fireEvent.change(field, {
    target: { value: "Кому @alice ", selectionStart: 5, selectionEnd: 5 },
  });
  typeAt(field, field.value, 9);
  typeAt(field, field.value + "привет");
  await settle();
  expect(mentions.account.readMentionPeople).not.toHaveBeenCalled();
});

test("replacing a completed channel's separator with a comma keeps prose out of directory searches", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "Перейдём в ~диз");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("Перейдём в ~design-review ");

  const address = field.value.trimEnd();
  typeAt(field, field.value, address.indexOf("-review"));
  expect(screen.queryByRole("listbox")).toBeNull();
  typeAt(field, address);
  typeAt(field, address + ",");
  typeAt(field, address + ", там продолжим разговор");
  expect(field.getAttribute("aria-describedby")).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(mentions.channels.search).not.toHaveBeenCalled();

  typeAt(field, field.value + " ~qa");
  await screen.findByRole("option", { name: /~qa/ });
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.[1]).toBe("qa"),
  );
});
test.each(["_", "-", "-ops"])(
  "extending the selected slug by %s searches the new address",
  async (extension) => {
    const mentions = channelSource();
    const address = "design-review" + extension;
    mentions.channels.joined.push(channelRoom(49, address, "Second channel"));
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, "~диз");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("~design-review ");
    for (const suffix of ["", " ", ", next"]) {
      const caret = address.length + 1;
      fireEvent.change(field, {
        target: {
          value: "~" + address + suffix,
          selectionStart: caret,
          selectionEnd: caret,
        },
      });
      await screen.findByRole("option", { name: new RegExp(address) });
      await waitFor(() =>
        expect(mentions.channels.search.mock.lastCall?.[1]).toBe(address),
      );
    }
  },
);
test.each(["—", "-"])(
  "a channel before %s stays completed as the caret advances",
  async (separator) => {
    const mentions = channelSource();
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, `See:~диз${separator}next`, 8);
    expect(
      await screen.findByRole("option", { name: /~design-review/ }),
    ).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe(`See:~design-review${separator}next`);
    typeAt(field, field.value, `See:~design-review${separator}`.length);
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    typeAt(field, field.value + "word");
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    if (separator === "-") {
      const prefix = "See:~design-review-ops";
      fireEvent.change(field, {
        target: {
          value: prefix + "-nextword",
          selectionStart: prefix.length,
          selectionEnd: prefix.length,
        },
      });
      await waitFor(() =>
        expect(mentions.channels.search.mock.lastCall?.[1]).toBe(
          "design-review-ops",
        ),
      );
    }
    typeAt(field, "See:~design-review- next steps");
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    typeAt(field, field.value + " ~диз");
    expect(
      await screen.findByRole("option", { name: /~design-review/ }),
    ).toBeTruthy();
  },
);
test.each([1, 2])(
  "replacing a retained dash and moving across %i characters keeps the picker closed",
  async (count) => {
    const mentions = channelSource();
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, "~диз— next steps", 4);
    fireEvent.keyDown(field, { key: "Enter" });
    const slug = "~design-review";
    expect(field.value).toBe(slug + "— next steps");
    fireEvent.change(field, {
      target: {
        value: slug + "- next steps",
        selectionStart: slug.length + count,
        selectionEnd: slug.length + count,
      },
    });
    typeAt(field, field.value, slug.length + 1);
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  },
);
test.each(["", "-"])(
  "replacing the inserted space with '%s' joins the adjacent slug for lookup",
  async (separator) => {
    const mentions = channelSource();
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, "~диз");
    fireEvent.keyDown(field, { key: "Enter" });
    const slug = "~design-review";
    typeAt(field, slug + " ops");
    const joined = slug + separator + "ops";
    fireEvent.change(field, {
      target: {
        value: joined,
        selectionStart: slug.length + separator.length,
        selectionEnd: slug.length + separator.length,
      },
    });
    typeAt(field, field.value, field.value.length);
    await waitFor(() =>
      expect(mentions.channels.search.mock.lastCall?.[1]).toBe(joined.slice(1)),
    );
  },
);
test("consuming retained punctuation can start a slug edit, while a surviving dash stays a separator", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  const slug = "~design-review";
  typeAt(field, "~диз-- next steps", 4);
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.change(field, {
    target: {
      value: slug + "- next steps",
      selectionStart: slug.length,
      selectionEnd: slug.length,
    },
  });
  typeAt(field, field.value, slug.length + 1);
  expect(field.getAttribute("aria-describedby")).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
  typeAt(field, "~диз,", 4);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe(slug + ",");
  typeAt(field, slug + "-ops");
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.[1]).toBe(
      "design-review-ops",
    ),
  );
});
test.each([
  ["ops", "-"],
  ["", "_"],
  ["", "-"],
])(
  "replacing a retained comma before '%s' with '%s' searches the resulting slug",
  async (suffix, replacement) => {
    const mentions = channelSource();
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, "~диз," + suffix, 4);
    fireEvent.keyDown(field, { key: "Enter" });
    const slug = "~design-review";
    expect(field.value).toBe(slug + "," + suffix);
    const joined = slug + replacement + suffix;
    fireEvent.change(field, {
      target: {
        value: joined,
        selectionStart: slug.length + 1,
        selectionEnd: slug.length + 1,
      },
    });
    typeAt(field, field.value, joined.length);
    await waitFor(() =>
      expect(mentions.channels.search.mock.lastCall?.[1]).toBe(joined.slice(1)),
    );
  },
);
test.each([
  ["—", "-"],
  ["— ", "-"],
  ["—\u00a0", "-"],
  ["— ", "-next steps"],
])(
  "restyling the dash %j with a paste of %j before adjacent prose keeps the selected link closed",
  async (separator, pasted) => {
    const mentions = channelSource();
    render(<Editor mentions={mentions} />);
    const field = input();
    field.focus();
    typeAt(field, "~диз" + separator + "next steps", 4);
    fireEvent.keyDown(field, { key: "Enter" });
    const slug = "~design-review";
    expect(field.value).toBe(slug + separator + "next steps");
    fireEvent.change(field, {
      target: {
        value: slug + "-next steps",
        selectionStart: slug.length + pasted.length,
        selectionEnd: slug.length + pasted.length,
      },
    });
    typeAt(field, field.value, slug.length + 5);
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    await settle();
    expect(mentions.channels.search).not.toHaveBeenCalled();
  },
);
test("stale signed matches disappear on term or permission changes; archives belong only to members", async () => {
  const mentions = channelSource();
  mentions.channels.archives = true;
  const mine = channelRoom(31, "old-project", "Old", "P", 5);
  mentions.channels.joined.push(mine);
  mentions.channels.search.mockResolvedValueOnce([
    mine,
    channelRoom(32, "other-old", "Old other", "O", 6),
    otherRoom,
  ]);
  const view = render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~");
  await screen.findByRole("option", { name: /~qa/ });
  expect(
    screen.getByRole("option", { name: /Архивный канал/ }).textContent,
  ).toContain("~old-project");
  expect(screen.queryByRole("option", { name: /~other-old/ })).toBeNull();
  view.rerender(
    <Editor
      mentions={{
        ...mentions,
        channels: { ...mentions.channels, canSearch: false },
      }}
    />,
  );
  expect(screen.queryByRole("group", { name: "Другие каналы" })).toBeNull();
  typeAt(field, "~диз");
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "~design-review",
  );
});
test("a failed channel search can be retried without modifying the draft", async () => {
  const mentions = channelSource();
  mentions.channels.search.mockRejectedValueOnce(new Error("network"));
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~qa");
  fireEvent.click(await screen.findByRole("button", { name: "Повторить" }));
  await screen.findByRole("option", { name: /~qa/ });
  expect(field.value).toBe("~qa");
});

test("moving through channel choices keeps the live name and current insertion point", () => {
  const mentions = channelSource();
  const displayName = vi.fn(() => ownRoom.displayName);
  const joined = [
    {
      ...ownRoom,
      get displayName() {
        return displayName();
      },
    },
    otherRoom,
    channelRoom(31, "docs", "Документы"),
  ];
  const editor = (rows: typeof joined) => (
    <Editor
      mentions={{
        ...mentions,
        channels: { ...mentions.channels, joined: rows },
      }}
      online={false}
    />
  );
  const icons = vi.spyOn(channelIcons, "DirectoryChannelIcon");
  const view = render(editor(joined));
  const field = input();
  field.focus();
  typeAt(field, "~");
  const second = screen.getAllByRole("option")[1];
  expect(displayName).toHaveBeenCalled();
  displayName.mockClear();
  icons.mockClear();
  try {
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(options()).toHaveLength(3);
    // Only the old and new selections need to render.
    expect(icons).toHaveBeenCalledTimes(2);
  } finally {
    icons.mockRestore();
  }
  expect(displayName).not.toHaveBeenCalled();
  expect(field.getAttribute("aria-activedescendant")).toBe(second.id);
  const updated = joined.map((room) => ({
    ...room,
    displayName: `Новый ${room.displayName}`,
  }));
  view.rerender(editor(updated));
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "Новый",
  );
  typeAt(field, "См. ~, далее", 5);
  fireEvent.click(screen.getByRole("option", { name: /~qa/ }));
  expect(field.value).toBe("См. ~qa, далее");
  expect(field.selectionStart).toBe(7);
  expect(mentions.channels.search).not.toHaveBeenCalled();
});

test("clicking an unchanged channel row uses the latest completion callback", () => {
  const mentions = channelSource();
  const previous = vi.fn();
  const current = vi.fn();
  const view = render(
    <Editor mentions={mentions} online={false} complete={previous} />,
  );
  const field = input();
  field.focus();
  typeAt(field, "См. ~диз");
  const row = screen.getByRole("option", { name: /~design-review/ });
  view.rerender(
    <Editor mentions={mentions} online={false} complete={current} />,
  );
  fireEvent.click(row);
  expect(current).toHaveBeenCalledExactlyOnceWith("См. ~design-review ");
  expect(previous).not.toHaveBeenCalled();
});

test("late channel results belong to the exact team and do not replace the keyboard choice", async () => {
  const mentions = channelSource();
  let late!: (
    rows: Awaited<ReturnType<typeof mentions.channels.search>>,
  ) => void;
  mentions.channels.search.mockReturnValueOnce(
    new Promise((resolve) => {
      late = resolve;
    }),
  );
  const view = render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~");
  await waitFor(() =>
    expect(mentions.channels.search).toHaveBeenCalledTimes(1),
  );
  const otherAccount = channelSource();
  let later!: (
    rows: Awaited<ReturnType<typeof otherAccount.channels.search>>,
  ) => void;
  otherAccount.channels.search.mockReturnValueOnce(
    new Promise((resolve) => {
      later = resolve;
    }),
  );
  view.rerender(<Editor mentions={{ ...otherAccount, teamId: id(75) }} />);
  await act(async () => late([channelRoom(33, "old-team", "Старая команда")]));
  expect(screen.queryByRole("option", { name: /~old-team/ })).toBeNull();
  await act(async () => later([otherRoom]));
  await screen.findByRole("option", { name: /~qa/ });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "~design-review",
  );
  typeAt(field, "См. ~qa, дальше", 7);
  const option = await screen.findByRole("option", { name: /~qa/ });
  fireEvent.click(option);
  expect(field.value).toBe("См. ~qa, дальше");
});

test("IME keeps Enter for composition while a touch can choose a channel", async () => {
  const mentions = channelSource();
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  fireEvent.compositionStart(field);
  typeAt(field, "~qa");
  const option = await screen.findByRole("option", { name: /~qa/ });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(field.value).toBe("~qa");
  fireEvent.pointerDown(option, { pointerType: "touch" });
  fireEvent.click(option);
  expect(field.value).toBe("~qa ");
});

test("returning to a term waits for a new signed response", async () => {
  const mentions = channelSource();
  const revoked = channelRoom(33, "qa-plan", "QA Plan", "P");
  mentions.channels.search
    .mockResolvedValueOnce([revoked])
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce([]);
  render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~qa");
  await screen.findByRole("option", { name: /~qa-plan/ });
  typeAt(field, "~qax");
  await waitFor(() =>
    expect(mentions.channels.search.mock.lastCall?.[1]).toBe("qax"),
  );
  typeAt(field, "~qa");
  expect(screen.queryByRole("option", { name: /~qa-plan/ })).toBeNull();
  await screen.findByText("Каналы не найдены.", {
    selector: ".composer-mention__notice *",
  });
});

test("current joined-channel metadata supersedes an older directory reply", async () => {
  const mentions = channelSource();
  const view = render(<Editor mentions={mentions} />);
  const field = input();
  field.focus();
  typeAt(field, "~");
  await screen.findByRole("option", { name: /~qa/ });
  const channels = {
    ...mentions.channels,
    joined: [{ ...ownRoom, deleteAt: 7 }],
  };
  view.rerender(<Editor mentions={{ ...mentions, channels }} />);
  expect(screen.queryByRole("option", { name: /~design-review/ })).toBeNull();
  view.rerender(
    <Editor
      mentions={{ ...mentions, channels: { ...channels, archives: true } }}
    />,
  );
  expect(
    screen
      .getByRole("option", { name: /~design-review/ })
      .getAttribute("aria-label"),
  ).toContain("Архивный канал");
});
