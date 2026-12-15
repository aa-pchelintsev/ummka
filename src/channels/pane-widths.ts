export function workspaceWidthClass(width: number) {
  return width <= 740 ? "compact" : width <= 900 ? "medium" : "wide";
}

export type PaneWidthMode = "closed" | "right" | "channelThread" | "thread";
export type PaneWidthKey = "navigation" | "right" | "thread";
export type PaneWidthChoices = Partial<Record<PaneWidthKey, number>>;
const keys = ["navigation", "right", "thread"] as const;
const storageKey = (pane: PaneWidthKey) => `ummka.layout.width.${pane}`;

export function devicePaneWidths(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  return {
    read() {
      const values: PaneWidthChoices = {};
      for (const key of keys) {
        const raw = storage.getItem(storageKey(key));
        if (raw === null) continue;
        const value = Number(raw);
        if (Number.isSafeInteger(value) && value > 0 && String(value) === raw)
          values[key] = value;
      }
      return values;
    },
    set(key: PaneWidthKey, width: number | null) {
      if (width === null) {
        storage.removeItem(storageKey(key));
        return;
      }
      if (!Number.isSafeInteger(width) || width <= 0)
        throw new RangeError("Expected a positive integer pane width.");
      storage.setItem(storageKey(key), String(width));
    },
  };
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export function paneGeometry(
  width: number,
  preferences: PaneWidthChoices,
  panel: PaneWidthMode,
) {
  if (!Number.isFinite(width) || width <= 740) return null;
  const minNavigation = 168;
  const minRight = width <= 900 ? 264 : 304;
  const minConversation = Math.min(
    panel === "thread" ? 284 : 352,
    width - minNavigation - minRight,
  );
  const maxNavigation = Math.min(
    420,
    width - minConversation - (panel === "closed" ? 0 : minRight),
  );
  const defaultNavigation = width > 1100 ? 244 : width > 900 ? 216 : 180;
  const navigation = clamp(
    preferences.navigation ?? defaultNavigation,
    minNavigation,
    maxNavigation,
  );
  const available = width - navigation;
  const left = { width: navigation, min: minNavigation, max: maxNavigation };
  if ((panel === "thread" || panel === "channelThread") && available < 760)
    return {
      single: true,
      navigation: left,
      right: {
        width: available,
        min: available,
        max: available,
        expanded: available,
      },
    };
  if (panel === "thread") {
    const min = Math.max(460, available - 440);
    const max = available - 300;
    const list = available >= 1100 ? 400 : available >= 900 ? 360 : 300;
    return {
      navigation: left,
      right: {
        width: clamp(preferences.thread ?? min, min, max),
        min,
        max,
        expanded: available - list,
      },
    };
  }
  const paneLimit = 1536;
  const expansionGap = 48;
  const fixedMax = width > 1680 ? 776 : width > 1200 ? 464 : 400;
  const normalLimit = Math.max(fixedMax, Math.floor(available / 2));
  const maxRight = Math.max(
    minRight,
    Math.min(
      normalLimit,
      paneLimit - expansionGap,
      available - minConversation,
    ),
  );
  const expandedMin = maxRight + expansionGap;
  const expandedMax = Math.min(paneLimit, available - minConversation);
  const expanded =
    expandedMin <= expandedMax
      ? clamp(Math.round(available * 0.6), expandedMin, expandedMax)
      : maxRight;
  const defaultRight = width > 1680 ? 500 : width > 900 ? 400 : 300;
  const right = clamp(preferences.right ?? defaultRight, minRight, maxRight);
  return {
    navigation: left,
    right: { width: right, min: minRight, max: maxRight, expanded },
  };
}
