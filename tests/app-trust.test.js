// Run: node --test system/tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const { isThirdPartyApp } = require("../lib/app-trust.js");

test("acode-repo-is-trusted", () => {
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/mariowOS/acode.git" }), false);
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/mariowOS/acode" }), false);
  assert.equal(isThirdPartyApp({ repoUrl: "https://raw.githubusercontent.com/mariowOS/acode/refs/heads/main/icon.png" }), false);
});

test("other-repos-of-the-owner-are-not", () => {
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/mariowOS/other.git" }), true);
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/mariowOS/acode-evil.git" }), true);
});

test("trusted-owners-and-builtins", () => {
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/hyadeOSS/x.git" }), false);
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com/mariowstech/y" }), false);
  assert.equal(isThirdPartyApp({}), false);
  assert.equal(isThirdPartyApp(null), false);
});

test("dot-segments-cannot-borrow-trust", () => {
  // Review I1: the real path of these is /attacker/evil.git.
  for (const url of [
    "https://github.com/mariowOS/acode/../../attacker/evil.git",
    "https://github.com/mariowOS/acode/%2e%2e/%2e%2e/attacker/evil.git",
    "https://github.com/hyadeOSS/x/../../attacker/evil.git",
    "https://github.com/mariowOS%2facode.git",
    "https://github.com/mariowOS\\acode.git"
  ]) assert.equal(isThirdPartyApp({ repoUrl: url }), true, url);
});

test("foreign-hosts-are-third-party", () => {
  assert.equal(isThirdPartyApp({ repoUrl: "https://evil.com/mariowOS/acode.git" }), true);
  assert.equal(isThirdPartyApp({ repoUrl: "https://github.com.evil.com/mariowOS/acode.git" }), true);
});
