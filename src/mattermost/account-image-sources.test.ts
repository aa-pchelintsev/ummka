import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import {
  accountImageSources,
  prepareProfileImage,
} from "./account-image-sources.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.mocked(invoke).mockReset());
test("two mounted copies use one address until the last reader releases it", async () => {
  const life = new AbortController(),
    a = new AbortController(),
    b = new AbortController();
  vi.mocked(invoke).mockResolvedValue("1/2/test");
  const images = accountImageSources(1, life.signal);
  const source = { kind: "team", id: "a".repeat(26), version: 1 } as const;
  const [left, right] = await Promise.all([
    images.acquire(source, a.signal),
    images.acquire(source, b.signal),
  ]);
  expect(invocationCount()).toBe(1);
  expect(left).toBe(right);
  expect(images.peek(source)).toBe(left);
  a.abort();
  expect(invocationCount()).toBe(1);
  b.abort();
  expect(images.peek(source)).toBeUndefined();
  expect(invoke).toHaveBeenLastCalledWith("revoke_image_source", {
    path: "1/2/test",
  });
});
function invocationCount() {
  return vi.mocked(invoke).mock.calls.length;
}
test("retirement during registration revokes the delayed result", async () => {
  let finish!: (path: string) => void;
  vi.mocked(invoke)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve as typeof finish;
        }),
    )
    .mockResolvedValue(undefined);
  const life = new AbortController(),
    images = accountImageSources(1, life.signal);
  const ready = images.acquire(
    { kind: "emoji", id: "b".repeat(26) },
    new AbortController().signal,
  );
  life.abort();
  finish("old");
  await expect(ready).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).toHaveBeenLastCalledWith("revoke_image_source", {
    path: "old",
  });
});

test("one caller can cancel a pending shared registration immediately", async () => {
  let finish!: (value: string) => void;
  const grant = new Promise<string>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockReturnValueOnce(grant).mockResolvedValue(undefined);
  const a = new AbortController();
  const b = new AbortController();
  const images = accountImageSources(1, new AbortController().signal);
  const source = { kind: "team", id: "c".repeat(26), version: 1 } as const;
  const first = images.acquire(source, a.signal);
  const second = images.acquire(source, b.signal);
  a.abort();
  await expect(first).rejects.toBe(a.signal.reason);
  finish("test");
  expect((await second).url).toMatch(/\/test$/);
  expect(invocationCount()).toBe(1);
  b.abort();
  expect(invoke).toHaveBeenLastCalledWith("revoke_image_source", {
    path: "test",
  });
});

test("failed registrations detach their readers before a retry", async () => {
  const life = new AbortController();
  const caller = new AbortController();
  const add = vi.spyOn(AbortSignal.prototype, "addEventListener");
  const remove = vi.spyOn(AbortSignal.prototype, "removeEventListener");
  try {
    const images = accountImageSources(1, life.signal);
    const source = { kind: "team", id: "a".repeat(26), version: 1 } as const;
    for (let n = 0; n < 3; n++) {
      vi.mocked(invoke).mockRejectedValueOnce(Error("registration"));
      await expect(images.acquire(source, caller.signal)).rejects.toThrow(
        "registration",
      );
    }
    const readers = add.mock.calls.filter(
      ([name, fn]) =>
        name === "abort" && typeof fn === "function" && fn.name === "release",
    );
    expect(readers).toHaveLength(3);
    for (const [, fn] of readers)
      expect(remove).toHaveBeenCalledWith("abort", fn);
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});

test("decorated attachment and plain reader share the native request", async () => {
  const request = {
    fileId: "a".repeat(26),
    variant: "thumbnail",
    access: "obtain",
    maxWidth: 48,
    maxHeight: 48,
  } as const;
  const target = { kind: "attachment", request } as const;
  const decorated = {
    ...target,
    title: "photo",
    request: { ...request, label: "small" },
  };
  const owner = new AbortController();
  const images = accountImageSources(1, owner.signal);
  vi.mocked(invoke).mockResolvedValue("picture");
  const [first, second] = await Promise.all([
    images.acquire(decorated, owner.signal),
    images.acquire(target, owner.signal),
  ]);
  expect(first).toBe(second);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("grant_image_source", {
    rid: 1,
    source: target,
  });
  owner.abort();
});

test("retirement before a warm acquisition settles rejects the address", async () => {
  const life = new AbortController();
  const reader = new AbortController();
  const images = accountImageSources(1, life.signal);
  const target = { kind: "team", id: "a".repeat(26), version: 1 } as const;
  vi.mocked(invoke).mockResolvedValue("picture");
  await images.acquire(target, reader.signal);
  const warm = images.acquire(target, reader.signal);
  queueMicrotask(() => life.abort());
  await expect(warm).rejects.toMatchObject({ name: "AbortError" });
  expect(images.peek(target)).toBeUndefined();
});

test("a team icon check gets a fresh address for the same Mattermost version", async () => {
  const account = new AbortController();
  const sources = accountImageSources(1, account.signal);
  const target = { kind: "team", id: "a".repeat(26), version: 1 } as const;
  const verified = { ...target, revision: 1 };
  vi.mocked(invoke)
    .mockResolvedValueOnce("original")
    .mockResolvedValueOnce("updated")
    .mockResolvedValue(undefined);
  try {
    const old = await sources.acquire(target, account.signal);
    const current = await sources.acquire(verified, account.signal);
    expect(old.url).not.toBe(current.url);
    expect(sources.peek(target)).toBe(old);
    expect(sources.peek(verified)).toBe(current);
    expect(await sources.acquire(verified, account.signal)).toBe(current);
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(invoke)).toHaveBeenNthCalledWith(2, "grant_image_source", {
      rid: 1,
      source: target,
    });
  } finally {
    account.abort();
  }
});

test("a cancelled profile reader never starts decoding a warm image", async () => {
  const life = new AbortController();
  const reader = new AbortController();
  const sources = accountImageSources(1, life.signal);
  const target = { kind: "profile", id: "a".repeat(26), version: 1 } as const;
  vi.mocked(invoke).mockResolvedValue("picture");
  await sources.acquire(target, life.signal);
  const image = vi.fn();
  vi.stubGlobal("Image", image);
  try {
    const prepared = prepareProfileImage(
      sources,
      { id: target.id, lastPictureUpdate: target.version },
      reader.signal,
    );
    queueMicrotask(() => queueMicrotask(() => reader.abort()));
    await expect(prepared).rejects.toMatchObject({ name: "AbortError" });
    expect(image).not.toHaveBeenCalled();
    expect(sources.peek(target)).toBeDefined();
  } finally {
    life.abort();
    vi.unstubAllGlobals();
  }
});

test("a retired emoji reader cannot publish a delayed miss", async () => {
  const life = new AbortController();
  const old = new AbortController();
  const miss = vi.fn();
  const sources = accountImageSources(1, life.signal, miss);
  const notify = vi.fn();
  sources.onMissingEmoji(notify);
  const target = { kind: "emoji", id: "a".repeat(26) } as const;
  vi.mocked(invoke)
    .mockResolvedValueOnce("picture")
    .mockResolvedValue(undefined);
  const first = await sources.acquire(target, old.signal);
  let finish!: (value: { status: number }) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = first.result(old.signal);
  old.abort();
  const next = await sources.acquire(target, life.signal);
  vi.mocked(invoke).mockResolvedValueOnce({ status: 200 });
  expect(await next.result(life.signal)).toEqual({ status: 200 });
  finish({ status: 404 });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(miss).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  life.abort();
});

test("account retirement cancels an outstanding metadata read", async () => {
  const life = new AbortController();
  const reader = new AbortController();
  const sources = accountImageSources(1, life.signal);
  const target = { kind: "team", id: "a".repeat(26), version: 1 } as const;
  vi.mocked(invoke)
    .mockResolvedValueOnce("picture")
    .mockResolvedValue(undefined);
  const first = await sources.acquire(target, reader.signal);
  let finish!: (value: { status: number }) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = first.result(reader.signal);
  life.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  finish({ status: 200 });
  expect(reader.signal.aborted).toBe(false);
});

test("a confirmed emoji miss revokes the address and excludes it from reuse", async () => {
  const life = new AbortController();
  const reader = new AbortController();
  const miss = vi.fn();
  const sources = accountImageSources(1, life.signal, miss);
  const notify = vi.fn();
  sources.onMissingEmoji(notify);
  const target = { kind: "emoji", id: "a".repeat(26) } as const;
  vi.mocked(invoke).mockResolvedValueOnce("old").mockResolvedValue(undefined);
  const first = await sources.acquire(target, reader.signal);
  vi.mocked(invoke).mockResolvedValueOnce({ status: 404 });
  expect(await first.result(reader.signal)).toEqual({ status: 404 });
  expect(invoke).toHaveBeenLastCalledWith("revoke_image_source", {
    path: "old",
  });
  expect(miss).toHaveBeenCalledExactlyOnceWith(target.id);
  expect(notify).toHaveBeenCalledExactlyOnceWith(target.id);
  reader.abort();
  expect(sources.peek(target)).toBeUndefined();
  vi.mocked(invoke).mockResolvedValueOnce("new");
  const second = await sources.acquire(target, life.signal);
  expect(second.url).not.toBe(first.url);
  life.abort();
});

test("revoking a missed emoji rejects pending grants and metadata from that URL", async () => {
  const life = new AbortController();
  const sources = accountImageSources(1, life.signal);
  const target = { kind: "emoji", id: "a".repeat(26) } as const;
  vi.mocked(invoke).mockResolvedValueOnce("old").mockResolvedValue(undefined);
  const address = await sources.acquire(target, life.signal);
  let deliver!: (value: { status: number }) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const pending = address.result(life.signal);
  vi.mocked(invoke).mockResolvedValueOnce({ status: 404 });
  const missed = address.result(life.signal);
  const acquiring = sources.acquire(target, life.signal);
  expect(await missed).toEqual({ status: 404 });
  await expect(acquiring).rejects.toMatchObject({ name: "AbortError" });
  deliver({ status: 200 });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(sources.peek(target)).toBeUndefined();
  life.abort();
});

test("a confirmed emoji miss detaches readers that still have live signals", async () => {
  const life = new AbortController();
  const sources = accountImageSources(1, life.signal);
  const target = { kind: "emoji", id: "a".repeat(26) } as const;
  const add = vi.spyOn(AbortSignal.prototype, "addEventListener");
  const remove = vi.spyOn(AbortSignal.prototype, "removeEventListener");
  try {
    vi.mocked(invoke)
      .mockResolvedValueOnce("picture")
      .mockResolvedValue(undefined);
    const readers = [new AbortController(), new AbortController()];
    const [address] = await Promise.all(
      readers.map(({ signal }) => sources.acquire(target, signal)),
    );
    vi.mocked(invoke).mockResolvedValueOnce({ status: 404 });
    await address.result(readers[0].signal);
    const releases = add.mock.calls.filter(
      ([kind, callback]) =>
        kind === "abort" &&
        typeof callback === "function" &&
        callback.name === "release",
    );
    expect(releases).toHaveLength(2);
    for (const [, callback] of releases)
      expect(remove).toHaveBeenCalledWith("abort", callback);
    expect(readers.every(({ signal }) => !signal.aborted)).toBe(true);
  } finally {
    life.abort();
    add.mockRestore();
    remove.mockRestore();
  }
});

test("a background-only signed 404 retires the offscreen catalog entry", async () => {
  const life = new AbortController();
  const sources = accountImageSources(1, life.signal);
  const notify = vi.fn();
  sources.onMissingEmoji(notify);
  const id = "b".repeat(26);
  vi.mocked(invoke).mockResolvedValueOnce(true);
  await sources.prefetchEmoji(id);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("prefetch_emoji", {
    rid: 1,
    id,
  });
  expect(notify).toHaveBeenCalledExactlyOnceWith(id);
  life.abort();
});
