// Plays a real page: a visible pointer presses the page's own buttons, and the page's own code does the rest.
// It knows nothing about the page it plays. The page links player.css and calls:
//
//   const player = createPlayer({ steps: [
//     { say: "Lock it", press: { role: "button", name: "Seal Record" } },          a real click
//     { until: () => document.querySelector("h1").textContent === "Locked", what: "the locked page" },
//     { type: { role: "textbox", name: "Search" }, text: "Mali" },
//     { flip: { role: "switch", name: /weight/i }, to: false, optional: true },    left out if the page has no such switch
//   ] });
//
// One thing per step:
//   press: target            moves there, clicks and moves off the label again (drift: false stays)
//   point: target, for: ms   moves there and highlights it
//   flip: target, to: bool   clicks a switch, checkbox or radio, unless it already stands right
//   type: target, text       types into a field, letter by letter, over what stood there
//   pick: target, value      chooses an option of a <select>
//   scroll: target           brings it into view, nothing more
//   until: () => value       waits for the page's real state. `what` names it in the error message
//   run: async (tools) => {} anything else; tools are find, sleep and until, which obey Pause and Take Over
//   steps: () => [...]       more steps, decided at that moment
// With any step: say (caption of a few words, stays until the next one, "" clears it), rest (ms afterwards), limit (ms, default 15000),
// when: () => bool (skipped if false), optional: true (skipped if the target isn't there now).
// A target is {data: "action=send"} for [data-action="send"], {role, name}, {css}, {css, name} or () => element.
// `name` is a string (exact) or a RegExp. Data attributes survive a change of words. While a dialog is open only its content is found.
//
// Options: restart() for Play Again (default: reload the page), autoplay, rest (ms after each step, default 1000),
//   takenWords (what the bar says after Take Over),
//   joins(event): true for a person's click or key that belongs to the story. It pauses the play instead of ending it, the bar says joinWords,
//   and Resume goes back to the last step with `again: true`, so give the steps a `when` that looks at what the person chose,
//   expects(event): true for a person's press that the play itself waits for. The play just goes on,
//   pace (1; 1.5 makes the pointer and the rests half as slow again), onChange(state).
// Returns {state, play, pause, takeOver, done}. `done` resolves to "ended", "taken" or "failed".
// <html data-player> holds the state too: idle, playing, paused, ended, taken or failed.
// Keys: Space plays and pauses, Right goes to the next step, Left starts again. A click or a key in the page ends the play, and the page stays as it is.
// Keep a page's own bottom bar clear of the controls with `bottom: var(--player-space)`.

const LIMIT_MS = 15_000, REST_MS = 1000, LOOK_MS = 80;
const EASE = "cubic-bezier(0.45, 0, 0.2, 1)";
const ROLES = {
  button: "button, summary, [role=button], input:is([type=button], [type=submit])", link: "a[href], [role=link]", switch: "[role=switch]",
  checkbox: "input[type=checkbox], [role=checkbox]", radio: "input[type=radio], [role=radio]", textbox: "input:not([type]), input:is([type=text], [type=search], [type=email], [type=url], [type=tel], [type=password]), textarea, [role=textbox]",
  searchbox: "input[type=search], [role=searchbox]", combobox: "select, [role=combobox]", heading: "h1, h2, h3, h4, h5, h6, [role=heading]", dialog: "dialog, [role=dialog], [role=alertdialog]",
};
const ICONS = {
  play: "M8 5.2v13.6c0 .8.9 1.3 1.6.8l10-6.8c.6-.4.6-1.2 0-1.6l-10-6.8C8.9 3.9 8 4.4 8 5.2z",
  pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
};
const AIMED = ["press", "point", "flip", "type", "pick", "scroll"]; // the kinds that need an element
const STOPPED = Symbol("stopped"), AGAIN = Symbol("this step again");
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const between = (low, high) => low + Math.random() * (high - low);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function make(tag, className, ...kids) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...kids);
  return node;
}
function drawing(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

// ------------------------------------------------------------------ finding things as a person names them

const tidy = (text) => text.replace(/[\s\u200B]+/g, " ").trim();
export function nameOf(node) {
  const by = node.getAttribute("aria-labelledby");
  if (by) return tidy(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
  if (node.getAttribute("aria-label")) return tidy(node.getAttribute("aria-label"));
  if (node.labels?.length) return tidy([...node.labels].map((l) => l.textContent).join(" "));
  return tidy(node.textContent || node.value || node.placeholder || node.title || "");
}
const named = (node, name) => name === undefined || (name instanceof RegExp ? name.test(nameOf(node)) : nameOf(node) === tidy(name));
const cssOf = ({ data, role, css }) => {
  if (!data) return css ?? ROLES[role];
  const [key, value] = data.split("=");
  return value === undefined ? `[data-${key}]` : `[data-${key}="${CSS.escape(value)}"]`;
};
const describe = (target) => typeof target === "function" ? "the next element" : [target.data ?? target.role ?? target.css, target.name && `"${target.name}"`].filter(Boolean).join(" ");
const inPlay = (node) => { const { width, height } = node.getBoundingClientRect(); return width > 0 && height > 0 && node.checkVisibility({ visibilityProperty: true }); };
const openDialog = () => [...document.querySelectorAll("dialog:modal")].at(-1) ?? null;

export function look(target) {
  if (typeof target === "function") return target() ?? null;
  const scope = openDialog() ?? document;
  const css = cssOf(target);
  if (!css) throw new Error(`The player doesn't know the role "${target.role}"`);
  return [...scope.querySelectorAll(css)].find((n) => !n.closest(".player") && named(n, target.name) && inPlay(n)) ?? null;
}
const ready = (node) => !node.disabled && node.getAttribute("aria-disabled") !== "true";
const isOn = (node) => node.checked ?? (node.getAttribute("aria-checked") ?? node.getAttribute("aria-pressed")) === "true";

// ------------------------------------------------------------------ the player

export function createPlayer({ steps, restart = () => location.reload(), autoplay = false, rest = REST_MS, pace = 1, takenWords = "It's yours now", joins = () => false, joinWords = "Your choice", expects = () => false, onChange = () => {} }) {
  let state = "idle", single = false, skip = false, motion = null, at = null, done = 0, touched = false, tabbed = false, acting = false, joined = false, resting = null, finished;
  const over = new Promise((resolve) => { finished = resolve; });

  const main = make("button", "player-main"), take = make("button", "player-take", "Take Over"), words = make("p", "player-words"), line = make("span", "player-line");
  main.type = take.type = "button";
  main.setAttribute("aria-keyshortcuts", "Space");
  words.setAttribute("role", "status");
  const bar = make("div", "player-bar", main, words, take, line);
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Demo");
  const ring = make("div", "player-ring"), ripple = make("div", "player-ripple"), hand = make("div", "player-hand"), pointer = make("div", "player-pointer", ripple, hand);
  const stage = make("div", "player-stage", ring, pointer);
  stage.setAttribute("aria-hidden", "true");
  const layer = make("div", "player", stage, bar);
  layer.popover = "manual"; // the browser's top layer: above everything, without a z-index

  /** A modal dialog makes the rest of the page dead, so the controls move into it while it is open. */
  function settleIn() {
    const home = openDialog() ?? document.body;
    if (layer.parentNode === home && layer.matches(":popover-open")) return;
    const focused = layer.contains(document.activeElement) ? document.activeElement : null;
    if (layer.parentNode !== home) home.append(layer);
    if (!layer.matches(":popover-open")) layer.showPopover();
    focused?.focus({ preventScroll: true });
  }

  function set(next) {
    state = next;
    document.documentElement.dataset.player = next;
    const over = ["ended", "taken", "failed"].includes(next), playing = next === "playing";
    const label = playing ? "Pause" : next === "paused" ? "Resume" : over ? "Play Again" : "Play";
    main.replaceChildren(drawing(playing ? "pause" : "play"), make("span", "", label));
    take.hidden = !["playing", "paused"].includes(next);
    if (next === "taken") words.textContent = takenWords;
    if (motion) running() ? motion.play() : motion.pause();
    onChange(next);
  }
  const running = () => state === "playing" || single;

  // Everything that takes time goes through beat(): one frame, longer while paused, and an end as soon as the person takes over.
  async function beat() {
    const before = performance.now();
    await new Promise(requestAnimationFrame);
    const passed = performance.now() - before;
    while (state === "paused" && !single) await new Promise(requestAnimationFrame);
    if (!["playing", "paused"].includes(state)) throw STOPPED;
    if (joined) { joined = false; throw AGAIN; }
    if (resting !== null && (resting += Math.min(passed, 100)) > 900 * pace) { pointer.classList.remove("shown"); resting = null; } // off the page until it is needed again
    return Math.min(passed, 100); // a hidden tab or a busy moment doesn't use up a limit
  }
  async function sleep(ms) { for (let left = ms; left > 0 && !skip;) left -= await beat(); }
  async function until(test, { limit = LIMIT_MS, what = "the page" } = {}) {
    for (let waited = 0, since = LOOK_MS; ; ) {
      if (since >= LOOK_MS) { const found = await test(); if (found) { await beat(); return found; } since = 0; }
      if (waited > limit) throw new Error(`Waited ${Math.round(limit / 1000)} s for ${what}`);
      const ms = await beat();
      waited += ms; since += ms;
    }
  }
  const find = (target, { limit, what = describe(target) } = {}) => until(() => { const node = look(target); return node && ready(node) && node; }, { limit, what });

  /** Runs on the browser's animation thread, so it stays smooth while the page works. */
  async function animate(node, frames, options) {
    const move = motion = node.animate(frames, { fill: "both", easing: EASE, ...options, duration: options.duration * pace });
    if (!running()) move.pause();
    try { while (move.playState !== "finished") { if (skip) move.finish(); else await beat(); } }
    finally {
      motion = null;
      for (const [key, value] of Object.entries(frames.at(-1))) if (key !== "offset") node.style[key] = value;
      move.cancel();
    }
  }
  const place = ({ x, y }) => `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
  const unit = () => parseFloat(getComputedStyle(layer).fontSize);

  /** The part of the screen that neither the page's sticky bars nor the controls cover. */
  /** The page's own bar that stays put at this height, if it would cover the element. */
  function stuckAt(y, node) {
    if (!node || node.closest("dialog, [popover]")) return null;
    const r = node.getBoundingClientRect(), hit = document.elementsFromPoint(clamp(r.left + r.width / 2, 1, innerWidth - 1), y).find((n) => !n.closest(".player"));
    for (let n = hit; n && n !== document.body && !n.contains(node); n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return n.getBoundingClientRect();
    return null;
  }
  function clearArea(node) {
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(document.documentElement);
    const top = parseFloat(scrollPaddingTop) || 0, bottom = Math.max(parseFloat(scrollPaddingBottom) || 0, innerHeight - bar.getBoundingClientRect().top + 8);
    const above = stuckAt(1, node)?.bottom ?? 0, below = innerHeight - (stuckAt(innerHeight - bottom - 1, node)?.top ?? innerHeight), gap = unit() / 2;
    return { top: Math.min(Math.max(top, above && above + gap), innerHeight / 3), bottom: innerHeight - Math.min(Math.max(bottom, below && below + gap), innerHeight * 0.6) };
  }
  const fixed = (node) => { for (let n = node; n && n !== document.body; n = n.parentElement) if (["fixed", "sticky"].includes(getComputedStyle(n).position) || n.matches("dialog:modal")) return true; return false; };
  async function glideTo(box, to) {
    const start = box.scrollTop, end = clamp(to, 0, box.scrollHeight - box.clientHeight), way = end - start;
    if (Math.abs(way) < 2) return;
    const total = clamp(700 + Math.abs(way) * 12 / unit(), 700, 1600) * pace, set = (top) => box.scrollTo({ top, behavior: "instant" });
    for (let ms = 0; ms < total && !skip && !reduced();) { ms += await beat(); const t = clamp(ms / total, 0, 1); set(start + way * t * t * t * (10 - 15 * t + 6 * t * t)); }
    set(end);
  }
  async function bringIntoView(node, { top: atTop = false } = {}) {
    for (let box = node.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      const a = node.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (a.top < b.top || a.bottom > b.bottom) await glideTo(box, box.scrollTop + a.top - b.top - (b.height - Math.min(a.height, b.height)) / 2);
    }
    const { top, bottom, height } = node.getBoundingClientRect();
    if (fixed(node) && top >= 0 && bottom <= innerHeight) return;
    const area = clearArea(node), room = area.bottom - area.top;
    if (!atTop && top >= area.top && bottom <= area.bottom) return;
    if (!atTop && height > room && top <= area.top + room / 3 && bottom >= area.bottom) return; // too tall to fit, and already filling the screen
    await glideTo(document.scrollingElement, scrollY + top - area.top - (atTop || height > room ? 0 : (room - height) / 2));
  }

  /** Where a hand would land: near the middle, never twice the same. */
  function landing(node) {
    const r = node.getBoundingClientRect(), spread = (size) => Math.min(size * 0.16, unit() * 1.2);
    return { x: r.left + r.width / 2 + between(-1, 1) * spread(r.width), y: r.top + r.height * 0.54 + between(-1, 1) * spread(r.height) * 0.5 };
  }
  /** One soft start and landing, on a slight curve. Every frame is worked out before the move, so nothing is measured on the way. */
  async function travel(to, ms = null) {
    at ??= { x: innerWidth * 0.62, y: innerHeight * 0.8 };
    const from = at, dx = to.x - from.x, dy = to.y - from.y, far = Math.hypot(dx, dy), FRAMES = 24;
    if (far < 1) return;
    const bow = between(0.1, 0.14) * (dx < 0 ? 1 : -1) * 2; // a curve's middle lies half as far out as its control point
    const middle = { x: from.x + dx / 2 - dy * bow, y: from.y + dy / 2 + dx * bow };
    const on = (t, a, b, c) => (1 - t) ** 2 * a + 2 * t * (1 - t) * b + t * t * c;
    const frames = Array.from({ length: FRAMES + 1 }, (_, i) => ({ transform: place({ x: on(i / FRAMES, from.x, middle.x, to.x), y: on(i / FRAMES, from.y, middle.y, to.y) }) }));
    resting = null;
    pointer.style.transform = place(from);
    pointer.classList.add("shown");
    at = to;
    await animate(pointer, frames, { duration: ms ?? clamp(300 + 18 * far / unit(), 500, 1100) * between(0.95, 1.05) });
  }
  function mark(node) {
    if (!node) return ring.classList.remove("shown");
    const r = node.getBoundingClientRect(), gap = unit() * 0.3;
    Object.assign(ring.style, { width: `${r.width + 2 * gap}px`, height: `${r.height + 2 * gap}px`, transform: place({ x: r.left - gap, y: r.top - gap }) });
    ring.style.borderRadius = `${(parseFloat(getComputedStyle(node).borderTopLeftRadius) || 4) + gap}px`;
    ring.classList.add("shown");
  }
  /** Beside the lower right corner, so that what is pointed at stays readable. */
  function corner(node) {
    const r = node.getBoundingClientRect(), one = unit(), low = clearArea(node).bottom - one;
    return { x: Math.min(r.right + one * 0.9, innerWidth - one * 1.25), y: Math.min(r.bottom + one * 0.7, Math.max(low, r.top + one)) };
  }
  /** Moves off the label after the press, so the text stays readable. `from` is where the pressed element was. */
  async function drift(from) {
    const way = unit() * 3, down = from.bottom + way < clearArea().bottom ? 1 : -1, wide = from.width > way * 5;
    const side = from.right + way < innerWidth ? from.right + way * 0.6 : from.left - way * 0.6;
    await travel(wide ? { x: from.right - way * 0.35, y: from.top } // its corner: the label is in the middle
       : { x: clamp(side, way * 0.5, innerWidth - way * 0.5), y: at.y + down * way * 0.6 }, 600);
    resting = 0;
  }

  /** True when a person could press it: nothing lies on top at that point. */
  function reachable(node, { x, y }) {
    const hit = document.elementFromPoint(x, y);
    return hit && (node.contains(hit) || hit.contains(node) && hit.matches("label") || hit.closest("label")?.control === node);
  }
  async function goTo(target, step, beside = false) {
    let node = await find(target, step);
    await bringIntoView(node);
    for (let tries = 0; ; tries++) { // the page may redraw while the pointer is on its way
      const spot = beside ? corner(node) : landing(node);
      if (!reduced()) await travel(spot);
      const now = await find(target, step), r = now.getBoundingClientRect(), inside = spot.x >= r.left && spot.x <= r.right && spot.y >= r.top && spot.y <= r.bottom;
      node = now;
      if (beside || (inside && reachable(node, spot))) break;
      if (tries === 3) throw new Error(`Something covers ${describe(target)}`);
      await sleep(200);
      await bringIntoView(node);
    }
    mark(node);
    return node;
  }
  /** Returns where the element was, or null when no pointer is shown. */
  async function click(node) {
    const spot = node.getBoundingClientRect();
    await sleep(500 * pace);
    if (!reduced()) {
      await animate(hand, [{ transform: "scale(1)" }, { transform: "scale(0.8)" }], { duration: 100 });
      ripple.animate([{ transform: "scale(1)", opacity: 0.7 }, { transform: "scale(2.2)", opacity: 0 }], { duration: 450 * pace, easing: EASE });
    }
    await beat(); // the last chance for the person to be first
    if (!node.isConnected || !ready(node)) throw new Error(`"${nameOf(node)}" went away before the press`);
    mark(null);
    acting = true; // a scripted click on a checkbox still fires an input event the browser calls trusted
    try { node.click(); } finally { acting = false; }
    if (reduced()) return null;
    await sleep(150 * pace);
    await animate(hand, [{ transform: "scale(0.8)" }, { transform: "scale(1)" }], { duration: 220 });
    return spot;
  }

  // Frameworks watch the browser's own setter, so the value goes in through it.
  function enter(node, value, data) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, value);
    node.dispatchEvent(data === undefined ? new Event("input", { bubbles: true }) : new InputEvent("input", { bubbles: true, data, inputType: "insertText" }));
  }
  const acts = {
    async press(step) { const spot = await click(await goTo(step.press, step)); if (spot && step.drift !== false) await drift(spot); },
    async point(step) { await goTo(step.point, step, true); await sleep(step.for ?? 1200); mark(null); resting = 0; },
    async flip(step) {
      const { flip: target, to = true } = step;
      if (isOn(await find(target, step)) === to) return;
      const spot = await click(await goTo(target, step));
      await until(() => { const node = look(target); return node && isOn(node) === to; }, { limit: 3000, what: `${describe(target)} to turn ${to ? "on" : "off"}` });
      if (spot) await drift(spot);
    },
    async type(step) {
      const node = await goTo(step.type, step);
      await click(node);
      pointer.classList.remove("shown"); // as a cursor does while someone types; the page's own focus shows the field
      node.focus({ preventScroll: true });
      if (reduced()) enter(node, step.text);
      else for (let i = 1; i <= step.text.length; i++) { enter(node, step.text.slice(0, i), step.text[i - 1]); await sleep(between(70, 150) * pace); }
      node.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(300);
    },
    async pick(step) {
      const node = await goTo(step.pick, step);
      if (![...node.options].some((o) => o.value === step.value)) throw new Error(`${describe(step.pick)} has no option "${step.value}"`);
      await sleep(600);
      enter(node, step.value);
      node.dispatchEvent(new Event("change", { bubbles: true }));
      mark(null);
    },
    async scroll(step) { await bringIntoView(await find(step.scroll, step), { top: step.top }); },
    async until(step) { await until(step.until, step); },
    async run(step) { await step.run({ find, sleep, until }); },
    async steps(step) { await playAll(step.steps()); },
  };

  /** After a person joined in, the play goes back to the last step marked `again` (or on to the first one, if the person was faster), because what came after it may no longer be true. */
  async function playAll(list, top = false) {
    for (let i = 0; i < list.length; i++) {
      if (top) done = i;
      try { await playStep(list[i], top && list.length); }
      catch (e) {
        if (e !== AGAIN || !top) throw e;
        const before = list.findLastIndex((step, k) => k <= i && step.again), next = before < 0 ? list.findIndex((step) => step.again) : before;
        mark(null);
        pointer.classList.remove("shown");
        hand.style.transform = words.textContent = "";
        i = (next < 0 ? i : next) - 1;
      }
    }
  }
  async function playStep(step, top) {
    single = skip = false;
    if (step.when && !step.when()) return;
    const kind = Object.keys(acts).find((name) => name in step);
    if (step.optional && AIMED.includes(kind) && !look(step[kind])) return;
    await beat();
    if (step.say !== undefined) words.textContent = step.say;
    if (kind) await acts[kind](step);
    if (top) line.style.transform = `scaleX(${clamp(++done / top, 0, 1)})`;
    await sleep((step.rest ?? (kind === "steps" ? 0 : rest)) * pace);
  }
  function close(next, message) {
    motion?.cancel();
    ring.classList.remove("shown");
    pointer.classList.remove("shown");
    set(next);
    if (message) words.textContent = message;
    finished(next);
  }
  async function start() {
    set("playing");
    try { await playAll(steps, true); close("ended"); }
    catch (e) {
      if (e === STOPPED) return;
      console.error("Demo player:", e);
      close("failed", `The demo stopped. ${e.message}.`);
    }
  }

  const play = () => {
    if (state === "paused") return set("playing");
    if (state === "idle" && !touched) return void start();
    if (state !== "playing") restart(); // the page is no longer where the first step begins
  };
  const pause = () => { if (state === "playing") set("paused"); };
  const takeOver = () => { if (["playing", "paused"].includes(state)) close("taken"); };

  // ------------------------------------------------------------------ the person

  /** The person does a part of the story. True if the play waits for them now. */
  function join(event) {
    if (!live() || !joins(event)) return false;
    joined = true;
    if (state === "playing") set("paused");
    words.textContent = joinWords;
    return true;
  }
  const live = () => ["playing", "paused"].includes(state);
  const ours = (event) => event.composedPath().includes(layer);
  /** A person's own events are trusted, the player's clicks aren't. */
  function person(event) {
    if (!event.isTrusted || acting) return;
    if (ours(event)) { if (event.type !== "click" && event.type !== "input") event.stopImmediatePropagation(); return; } // a press on the controls isn't a press on the page
    if (expects(event) || (event.type === "pointerdown" && event.pointerType === "touch")) return; // it may be the start of a scroll
    if (state === "idle") touched = true;
    if (!join(event)) takeOver();
  }
  let swallowed = null;
  function key(event) {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey || expects(event)) return;
    const { code } = event, inside = ours(event);
    if (code === "Tab") { tabbed = true; return; }
    if (/^(Shift|Control|Alt|Meta|Page|Home|End|Caps|F\d|Audio|Media)/.test(code)) return;
    const control = event.target.closest?.("a, button, input, select, textarea, summary, [tabindex='0'], [contenteditable]") && !inside;
    if (state === "idle" ? code === "Space" && !control && !inside : live() && !(tabbed && control)) {
      const act = { Space: () => (live() && state === "playing" ? pause() : play()), ArrowRight: () => { skip = true; if (state === "paused") { single = true; motion?.play(); } }, ArrowLeft: restart }[code];
      if (act) {
        if (code === "Space" && inside) return event.stopImmediatePropagation(); // the button does it itself
        event.preventDefault();
        event.stopImmediatePropagation();
        swallowed = code;
        if (!event.repeat) act();
        return;
      }
    }
    if (inside) return event.stopImmediatePropagation();
    if (state === "idle" && control) touched = true;
    if (/^Arrow/.test(code) && !control) return; // scrolling
    if (!join(event)) takeOver();
  }
  // Some browsers press a focused button on keyup, even after keydown was stopped.
  const keyUp = (event) => { if (event.code === swallowed) { event.preventDefault(); event.stopImmediatePropagation(); swallowed = null; } };
  for (const kind of ["pointerdown", "click", "input"]) addEventListener(kind, person, true);
  addEventListener("keydown", key, true);
  addEventListener("keyup", keyUp, true);
  addEventListener("pointerdown", () => { tabbed = false; }, true);
  addEventListener("resize", () => { ring.classList.remove("shown"); at = at && { x: Math.min(at.x, innerWidth), y: Math.min(at.y, innerHeight) }; });

  main.addEventListener("click", () => (state === "playing" ? pause() : play()));
  take.addEventListener("click", takeOver);
  new MutationObserver(settleIn).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
  settleIn();
  set("idle");
  if (autoplay) start();
  return { get state() { return state; }, play, pause, takeOver, done: over };
}
