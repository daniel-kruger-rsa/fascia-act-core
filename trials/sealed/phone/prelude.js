globalThis.crypto = { getRandomValues: (a) => (__random(a), a) };
globalThis.performance = { now: __now };
globalThis.console = { log: (...a) => __print(a.join(" ")) };
if (!globalThis.TextEncoder) globalThis.TextEncoder = class { encode(s) { const u = unescape(encodeURIComponent(s)); return Uint8Array.from(u, (c) => c.charCodeAt(0)); } };
if (!globalThis.TextDecoder) globalThis.TextDecoder = class { decode(b) { return decodeURIComponent(escape(String.fromCharCode(...b))); } };
