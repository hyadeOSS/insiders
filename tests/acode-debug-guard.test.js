// Run: node --test system/tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDebuggablePreview, isAllowedMethod } = require("../lib/acode-debug-guard.js");

test("preview-webview-is-debuggable", () => {
  assert.equal(isDebuggablePreview({ type: "webview", url: "http://127.0.0.1:3000/acode-preview/UpPc/" }, 3000), true);
  assert.equal(isDebuggablePreview({ type: "webview", url: "http://127.0.0.1:3000/acode-preview/My%20App/index.html?x=1" }, 3000), true);
});

test("anything-else-is-not", () => {
  const no = (contents, port = 3000) => assert.equal(isDebuggablePreview(contents, port), false, JSON.stringify(contents));
  no({ type: "window", url: "http://127.0.0.1:3000/acode-preview/UpPc/" });
  no({ type: "webview", url: "http://127.0.0.1:3001/acode-preview/UpPc/" });
  no({ type: "webview", url: "http://localhost:3000/acode-preview/UpPc/" });
  no({ type: "webview", url: "http://127.0.0.1:3000/desktop/com.hyadeos.desktop.html" });
  no({ type: "webview", url: "http://127.0.0.1:3000/acode-preview/../desktop/x" });
  no({ type: "webview", url: "https://127.0.0.1:3000/acode-preview/UpPc/" });
  no({ type: "webview", url: "not a url" });
  no(null);
});

test("method-allowlist", () => {
  for (const ok of ["Debugger.stepOver", "Debugger.setBreakpointByUrl", "Runtime.getProperties", "Runtime.evaluate", "Page.reload"]) assert.equal(isAllowedMethod(ok), true, ok);
  for (const bad of ["Page.navigate", "Network.enable", "Debugger", "Target.attachToTarget", "Debugger.x;y", "", null]) assert.equal(isAllowedMethod(bad), false, String(bad));
});
