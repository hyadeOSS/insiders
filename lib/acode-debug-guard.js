// What ACode's debugger may touch (launcher.js, hyadeos:acode-debug-*): only an ACode preview
// running in a <webview> on this hyadeOS's own server, and only the Debugger and Runtime
// domains of the DevTools protocol (plus reloading the page, so breakpoints in startup code
// hit). Navigation, network, targets and the rest of the protocol stay out of reach.
function previewUrl(url, port) {
  let parsed;
  try { parsed = new URL(String(url)); } catch (e) { return null; }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.port !== String(port)) return null;
  return parsed.pathname.startsWith("/acode-preview/") ? parsed : null;
}

function isDebuggablePreview(contents, port) {
  if (!contents || contents.type !== "webview") return false;
  return !!previewUrl(contents.url, port);
}

function isAllowedMethod(method) {
  return typeof method === "string" && (/^(Debugger|Runtime)\.[A-Za-z]+$/.test(method) || method === "Page.reload");
}

module.exports = { isDebuggablePreview, isAllowedMethod, previewUrl };
