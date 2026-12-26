// Imported first in the worker, before any PDF code runs. A worker does not inherit the page's Content-Security-Policy
// from a <meta> tag, so this takes away every way to reach the network or to start another program.
const GONE = ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "WebTransport", "EventSource", "importScripts", "Worker", "SharedWorker",
  "BroadcastChannel", "RTCPeerConnection", "indexedDB", "caches", "FontFace"];
for (let scope = globalThis; scope && scope !== Object.prototype; scope = Object.getPrototypeOf(scope))
  for (const name of GONE) if (Object.hasOwn(scope, name)) {
    try { delete scope[name]; } catch { /* checked below */ }
  }
for (const name of GONE) {
  if (globalThis[name] !== undefined) Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
}
// When pdf.js finds no `window`, it takes over this worker's messages. Ours is the only voice here.
globalThis.window = null;
