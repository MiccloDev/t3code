// Chrome serializes this function into the extension's isolated world, not the page's world.
export function operatePage(operation, input, generation, allowedOrigin) {
  if (!["http:", "https:"].includes(location.protocol) || top !== window)
    return { error: "unavailable" };
  if (allowedOrigin && location.origin !== allowedOrigin) return { error: "approval" };
  const url = location.origin + location.pathname;
  const title = document.title.slice(0, 1024);
  if (operation === "status") return { url, title, loading: document.readyState === "loading" };
  const visible = (node) =>
    node.isConnected &&
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === "visible" &&
    !node.closest("[inert], [aria-hidden=true]");
  if (operation === "snapshot") {
    const refs = new Map();
    const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const tree = [];
    const interactive =
      "a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=textbox],[contenteditable=true]";
    for (const node of document.querySelectorAll(interactive)) {
      if (tree.length >= 150) break;
      if (!visible(node)) continue;
      const ref = `chrome-${nonce}-${tree.length}`;
      refs.set(ref, node);
      const labels = Array.from(node.labels ?? [], (label) => label.innerText).join(" ");
      const name = (
        node.getAttribute("aria-label") ||
        labels ||
        node.innerText ||
        node.getAttribute("placeholder") ||
        ""
      )
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 180);
      tree.push(
        `- ${node.getAttribute("role")?.slice(0, 40) || node.localName} ${JSON.stringify(name)} [ref=${ref}]`,
      );
    }
    globalThis.__t3SharedTab = { generation, refs };
    return {
      url,
      title,
      loading: document.readyState === "loading",
      visibleText: (document.body?.innerText ?? "").slice(0, 16000),
      accessibilityTree: tree.join("\n").slice(0, 20000),
      consoleEntries: [],
      networkEntries: [],
      actionTimeline: [],
      screenshot: { width: innerWidth, height: innerHeight },
    };
  }
  const state = globalThis.__t3SharedTab;
  const locator = input?.locator;
  const target =
    state?.generation === generation &&
    typeof locator === "string" &&
    locator.startsWith("aria-ref=")
      ? state.refs.get(locator.slice("aria-ref=".length))
      : undefined;
  if (
    !(target instanceof HTMLElement) ||
    !visible(target) ||
    target.matches(":disabled,[aria-disabled=true]")
  ) {
    return { error: "locator" };
  }
  if (operation === "fileTarget") {
    if (!(target instanceof HTMLInputElement) || target.type !== "file")
      return { error: "editable" };
    const indexes = [];
    for (let node = target; node.parentElement; node = node.parentElement) {
      indexes.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    }
    return { indexes };
  }
  if (operation === "click") {
    if (
      input.selector !== undefined ||
      input.x !== undefined ||
      (input.button !== undefined && input.button !== "left") ||
      (input.clickCount !== undefined && input.clickCount !== 1) ||
      target.matches("input[type=file], input[type=password]")
    )
      return { error: "unsupported" };
    target.click();
    return {};
  }
  if (operation === "type") {
    if (
      input.selector !== undefined ||
      typeof input.text !== "string" ||
      input.text.length > 16000
    ) {
      return { error: "unsupported" };
    }
    const prototype =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : target instanceof HTMLInputElement &&
            ["text", "search", "email", "url", "tel"].includes(target.type)
          ? HTMLInputElement.prototype
          : null;
    if (!prototype || target.readOnly || target.autocomplete.split(/\s+/).includes("one-time-code"))
      return { error: "editable" };
    const value = (input.clear ? "" : target.value) + input.text;
    target.focus();
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
    return {};
  }
  return { error: "unsupported" };
}
