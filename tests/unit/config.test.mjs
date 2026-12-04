import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, MAIL_SCOPE, normaliseConfig } from "../../web/core/config.js";

const where = { configUrl: "https://mail.example.test/app/config.json", origin: "https://mail.example.test" };

test("an empty config gets every default", () => {
  assert.deepEqual(normaliseConfig({}, where), {
    server: "https://mail.example.test",
    clientId: null,
    scope: "urn:ietf:params:oauth:scope:mail",
    themes: ["https://mail.example.test/app/themes/default.css"],
    plugins: [],
    startView: "inbox",
    auth: "oauth",
  });
  assert.equal(MAIL_SCOPE, "urn:ietf:params:oauth:scope:mail");
});

test("the server loses its trailing slashes", () => {
  assert.equal(normaliseConfig({ server: "https://jmap.example.com/" }, where).server, "https://jmap.example.com");
  assert.equal(normaliseConfig({ server: "https://jmap.example.com//" }, where).server, "https://jmap.example.com");
});

test("theme and plugin paths resolve against config.json's URL", () => {
  const config = normaliseConfig(
    { themes: ["themes/dark.css", "/global.css", "https://cdn.example.com/t.css"], plugins: ["plugins/a.js", "../shared/b.js"] },
    where,
  );
  assert.deepEqual(config.themes, [
    "https://mail.example.test/app/themes/dark.css",
    "https://mail.example.test/global.css",
    "https://cdn.example.com/t.css",
  ]);
  assert.deepEqual(
    config.plugins.map((plugin) => plugin.src),
    ["https://mail.example.test/app/plugins/a.js", "https://mail.example.test/shared/b.js"],
  );
});

test("a plugin may be a path or {src, options}; options default to {}", () => {
  const config = normaliseConfig({ plugins: ["plugins/folders.js", { src: "plugins/search.js", options: { limit: 5 } }, { src: "plugins/archive.js" }] }, where);
  assert.deepEqual(config.plugins, [
    { src: "https://mail.example.test/app/plugins/folders.js", options: {}, name: "folders" },
    { src: "https://mail.example.test/app/plugins/search.js", options: { limit: 5 }, name: "search" },
    { src: "https://mail.example.test/app/plugins/archive.js", options: {}, name: "archive" },
  ]);
});

test("a plugin's name is its file's name without the extension, made unique with -2, -3", () => {
  const config = normaliseConfig({ plugins: ["a/tool.js", "b/tool.mjs", { src: "c/tool.js" }, "d/other.js", "e/noextension"] }, where);
  assert.deepEqual(
    config.plugins.map((plugin) => plugin.name),
    ["tool", "tool-2", "tool-3", "other", "noextension"],
  );
});

test("unknown keys are kept for plugins to read", () => {
  const config = normaliseConfig({ archive: { folder: "Old" }, startView: "mailbox:1" }, where);
  assert.deepEqual(config.archive, { folder: "Old" });
  assert.equal(config.startView, "mailbox:1");
});

test("clientId and scope are kept when set, and null scope means no scope", () => {
  const config = normaliseConfig({ clientId: "webmail", scope: "openid offline_access" }, where);
  assert.equal(config.clientId, "webmail");
  assert.equal(config.scope, "openid offline_access");
  const nulls = normaliseConfig({ clientId: null, scope: null }, where);
  assert.equal(nulls.clientId, null);
  assert.equal(nulls.scope, null);
});

test("auth is oauth unless set to none", () => {
  assert.equal(normaliseConfig({}, where).auth, "oauth");
  assert.equal(normaliseConfig({ auth: "oauth" }, where).auth, "oauth");
  assert.equal(normaliseConfig({ auth: "none" }, where).auth, "none");
});

test("a wrong type on a known key throws an error naming the key and what was expected", () => {
  const cases = [
    [{ server: 5 }, /"server" must be a string/],
    [{ clientId: 7 }, /"clientId" must be a string or null/],
    [{ scope: ["openid"] }, /"scope" must be a string or null/],
    [{ startView: false }, /"startView" must be a string/],
    [{ auth: "basic" }, /"auth" must be "oauth" or "none"/],
    [{ auth: true }, /"auth" must be "oauth" or "none"/],
    [{ themes: "themes/a.css" }, /"themes" must be an array of paths/],
    [{ themes: ["a.css", 3] }, /"themes" must be an array of paths/],
    [{ plugins: "plugins/a.js" }, /"plugins" must be an array/],
    [{ plugins: ["a.js", 4] }, /"plugins\[1\]" must be a path or \{"src": path/],
    [{ plugins: [{ options: {} }] }, /"plugins\[0\]\.src" must be a path/],
    [{ plugins: [{ src: "a.js", options: [] }] }, /"plugins\[0\]\.options" must be an object/],
  ];
  for (const [raw, message] of cases) {
    assert.throws(() => normaliseConfig(raw, where), message, JSON.stringify(raw));
  }
});

test("config.json that isn't an object is refused", () => {
  assert.throws(() => normaliseConfig([], where), /must hold a JSON object/);
  assert.throws(() => normaliseConfig(null, where), /must hold a JSON object/);
});

test("loadConfig fetches config.json and normalises it", async () => {
  const fetch = async (url) => {
    assert.equal(url, where.configUrl);
    return new Response(JSON.stringify({ plugins: ["plugins/search.js"] }), { status: 200 });
  };
  const config = await loadConfig({ fetch, ...where });
  assert.equal(config.plugins[0].name, "search");
});

test("loadConfig explains a missing or unreadable config.json", async () => {
  await assert.rejects(loadConfig({ fetch: async () => new Response("", { status: 404 }), ...where }), /HTTP 404/);
  await assert.rejects(loadConfig({ fetch: async () => new Response("{nope", { status: 200 }), ...where }), /isn't valid JSON/);
  await assert.rejects(
    loadConfig({
      fetch: async () => {
        throw new TypeError("network down");
      },
      ...where,
    }),
    /Couldn't fetch .*network down/,
  );
});
