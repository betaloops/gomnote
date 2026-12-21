/**
 * Meeting-detection popup (src/domain/meeting-detect/prompt.ts builds what it shows). Plain script,
 * wrapped in an IIFE like capture.ts: no globals shared with the app UI script.
 * Text goes in with textContent only (the app name comes from config).
 *
 * A bar counts down view.timeoutMs (CSS animation, paused on hover); when it ends the popup
 * answers `secondary`, the safe choice ("Bỏ qua" / "Tiếp tục ghi").
 *
 * The bar sizes itself to its text (prompt.css), so after every render it reports its size and main
 * shrinks the window to it: the window must not be larger than what is drawn, or its transparent part
 * would swallow clicks meant for the call app behind it.
 */
(() => {
  const B = window.bridge;
  const $ = (id: string) => document.getElementById(id)!;
  let view: PromptView | null = null;
  const bar = $("bar");
  const card = $("card");

  /** Tell main how big the bar is now (after layout, rounded up: a fraction of a pixel would wrap the text). */
  const reportSize = () => {
    const r = card.getBoundingClientRect();
    void B.promptSize(Math.ceil(r.width), Math.ceil(r.height));
  };

  B.on("prompt", (v) => {
    view = v;
    $("card").className = `card ${v.kind}`;
    $("appName").textContent = v.appName;
    $("badge").textContent = v.badge;
    $("title").textContent = v.title;
    $("primaryLabel").textContent = v.primary.label;
    // One button on the bar: the safe answer is the ✕, its label only a tooltip.
    const close = $("secondary");
    close.title = v.secondary.label;
    close.setAttribute("aria-label", v.secondary.label);
    // Restart the countdown (a new question may replace the one on screen). CSSOM, not a style attribute: CSP allows it.
    bar.classList.remove("run");
    void bar.getBoundingClientRect().width; // the ring is an SVG circle: no offsetWidth to read for the reflow
    bar.style.animationDuration = `${v.timeoutMs}ms`;
    bar.classList.add("run");
    requestAnimationFrame(reportSize);
  });

  const answer = (which: "primary" | "secondary") => {
    if (!view) return;
    const action = view[which].action;
    view = null;
    bar.classList.remove("run");
    void B.promptAnswer(action);
  };
  bar.addEventListener("animationend", () => answer("secondary"));
  $("primary").addEventListener("click", () => answer("primary"));
  $("secondary").addEventListener("click", () => answer("secondary"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") answer("secondary");
  });
})();
