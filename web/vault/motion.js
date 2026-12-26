// Every movement of the app, in one place. Only position, scale and opacity move.
// Nobody waits for motion: the first click or key finishes it at once.
export const MOTION = { // milliseconds
  lock: 900, lockLine: 280, mark: 240, lift: 800, liftLine: 300, glide: 700, copyLater: 120, turnSpread: 180, turn: 320, change: 320, tint: 250,
  send: 600, rise: 500, back: 600, pale: 500, calm: 180, // calm: with reduced motion there is one short cross-fade instead
  rest: { lock: 300, glide: 400, send: 300 }, // for a demo that plays the steps one after another
};
export const EASE = { land: "cubic-bezier(0.2, 0, 0, 1)", across: "cubic-bezier(0.65, 0, 0.35, 1)" };
let slower = 1;
/** 1.6 plays everything 1.6 times slower. */
export const setPace = (factor) => { slower = factor; };

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Calls `finish` at the first click or key. The returned function stops listening. */
export function untilTouched(finish) {
  const kinds = ["pointerdown", "keydown"];
  const off = () => kinds.forEach((kind) => removeEventListener(kind, touched, true));
  function touched() { off(); finish(); }
  kinds.forEach((kind) => addEventListener(kind, touched, true));
  return off;
}

/**
 * Plays all moves together. A move is {node, frames, ms, delay, ease, calm, then}. `calm` are the frames for reduced motion, none by default.
 * `then` runs when that one move is over. The promise gives a function that lets go of the last frames.
 */
export async function play(moves) {
  const main = document.getElementById("main"), still = calm();
  const running = moves.filter((m) => !still || m.calm).map(({ node, frames, ms, delay = 0, ease = EASE.land, calm: quiet, then }) => {
    const move = node.animate(still ? quiet : frames, { duration: still ? MOTION.calm : ms * slower, delay: still ? 0 : delay * slower, easing: still ? "linear" : ease, fill: "both" });
    if (then) move.finished.then(then, () => {});
    return move;
  });
  if (still) moves.forEach((m) => { if (!m.calm) m.then?.(); });
  const finish = () => running.forEach((m) => m.finish());
  const off = untilTouched(finish);
  main.classList.add("moving");
  if (document.hidden) finish();
  await Promise.allSettled(running.map((m) => m.finished));
  off();
  main.classList.remove("moving");
  return () => running.forEach((m) => m.cancel());
}
export const FADE_IN = [{ opacity: 0 }, { opacity: 1 }], FADE_OUT = [{ opacity: 1 }, { opacity: 0 }];
