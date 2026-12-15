export function observeKeyboardNavigation(target: Window) {
  const root = target.document.documentElement;
  const attribute = "data-keyboard-navigation";

  function keydown(event: KeyboardEvent) {
    if (
      event.isTrusted &&
      event.key === "Tab" &&
      !event.isComposing &&
      !event.ctrlKey &&
      !event.metaKey
    )
      root.setAttribute(attribute, "");
  }
  function press(event: Event) {
    if (event.isTrusted) root.removeAttribute(attribute);
  }

  target.addEventListener("keydown", keydown, true);
  const presses =
    typeof PointerEvent === "undefined"
      ? ["touchstart", "mousedown"]
      : ["pointerdown"];
  for (const type of presses) target.addEventListener(type, press, true);
  return () => {
    target.removeEventListener("keydown", keydown, true);
    for (const type of presses) target.removeEventListener(type, press, true);
    root.removeAttribute(attribute);
  };
}
