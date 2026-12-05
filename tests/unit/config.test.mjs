import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, normaliseConfig } from "../../web/core/config.js";

const where = { configUrl: "https://mail.example.test/app/config.json" };

test("an empty config gets the default theme and no plugins", () => {
  assert.deepEqual(normaliseConfig({}, where), {
    themes: ["https://mail.example.test/app/themes/default.css"],
    plugins: [],
  });
});

test("theme paths resolve against config.json's URL", () => {
  const config = normaliseConfig({ themes: ["themes/dark.css", "/global.css", "https://cdn.example.com/t.css"] }, where);
  assert.deepEqual(config.themes, [
    "https://mail.example.test/app/themes/dark.css",
    "https://mail.example.test/global.css",
    "https://cdn.example.com/t.css",
  ]);
});

test("unknown keys are kept as they are", () => {
  const config = normaliseConfig({ archive: { folder: "Old" } }, where);
  assert.deepEqual(config.archive, { folder: "Old" });
});

test("a wrong type on themes throws an error naming the key", () => {
  for (const raw of [{ themes: "themes/a.css" }, { themes: ["a.css", 3] }, { themes: null }]) {
    assert.throws(() => normaliseConfig(raw, where), /"themes" must be an array of paths/, JSON.stringify(raw));
  }
});

test("a theme path that isn't a valid URL throws an error naming the key and the path", () => {
  assert.throws(() => normaliseConfig({ themes: ["https://"] }, where), /"themes" has a path that isn't a valid URL: "https:\/\/"/);
});

test("a plugin given as a path keeps the path, resolves it and gets empty options", () => {
  assert.deepEqual(normaliseConfig({ plugins: ["plugins/hello.js"] }, where).plugins, [
    { path: "plugins/hello.js", url: "https://mail.example.test/app/plugins/hello.js", options: {} },
  ]);
});

test("a plugin given as an object keeps its options", () => {
  const options = { greeting: "Hello", times: 2 };
  assert.deepEqual(normaliseConfig({ plugins: [{ module: "plugins/hello.js", options }] }, where).plugins, [
    { path: "plugins/hello.js", url: "https://mail.example.test/app/plugins/hello.js", options },
  ]);
});

test("a plugin given as an object without options gets empty options", () => {
  assert.deepEqual(normaliseConfig({ plugins: [{ module: "plugins/hello.js" }] }, where).plugins, [
    { path: "plugins/hello.js", url: "https://mail.example.test/app/plugins/hello.js", options: {} },
  ]);
});

test("plugins listed without options each get an options object of their own", () => {
  const [first, second, third] = normaliseConfig(
    { plugins: ["plugins/a.js", "plugins/b.js", { module: "plugins/c.js" }] },
    where,
  ).plugins;
  assert.notStrictEqual(first.options, second.options);
  assert.notStrictEqual(second.options, third.options);
  assert.notStrictEqual(first.options, third.options);
});

test("plugin paths resolve against config.json's URL, in config order", () => {
  const config = normaliseConfig(
    { plugins: ["plugins/a.js", { module: "/global.js" }, "https://plugins.example.com/b.js"] },
    where,
  );
  assert.deepEqual(
    config.plugins.map((plugin) => [plugin.path, plugin.url]),
    [
      ["plugins/a.js", "https://mail.example.test/app/plugins/a.js"],
      ["/global.js", "https://mail.example.test/global.js"],
      ["https://plugins.example.com/b.js", "https://plugins.example.com/b.js"],
    ],
  );
});

test("a wrong type on plugins or on one of its entries throws an error naming the key", () => {
  const message =
    `config.json: "plugins" must be an array of paths, or of objects with a "module" path and optional "options".`;
  const wrong = [
    "plugins/a.js",
    null,
    { module: "plugins/a.js" },
    [3],
    [null],
    [["plugins/a.js"]],
    [{}],
    [{ module: 3 }],
    [{ options: {} }],
    ["plugins/a.js", true],
  ];
  for (const plugins of wrong) {
    assert.throws(() => normaliseConfig({ plugins }, where), { message }, JSON.stringify(plugins));
  }
});

test("plugin options that aren't an object throw an error naming the plugin", () => {
  for (const options of [null, [], "fast", 3, true]) {
    assert.throws(
      () => normaliseConfig({ plugins: [{ module: "plugins/a.js", options }] }, where),
      { message: `config.json: "plugins" has options that aren't an object, for "plugins/a.js".` },
      JSON.stringify(options),
    );
  }
});

test("a plugin path that isn't a valid URL throws an error naming the key and the path", () => {
  for (const plugins of [["https://"], [{ module: "https://" }]]) {
    assert.throws(
      () => normaliseConfig({ plugins }, where),
      { message: `config.json: "plugins" has a path that isn't a valid URL: "https://".` },
      JSON.stringify(plugins),
    );
  }
});

test("config.json that isn't an object is refused", () => {
  assert.throws(() => normaliseConfig([], where), /must hold a JSON object/);
  assert.throws(() => normaliseConfig(null, where), /must hold a JSON object/);
});

test("loadConfig fetches config.json without the cache and normalises it", async () => {
  const fetch = async (url, options) => {
    assert.equal(url, where.configUrl);
    assert.equal(options.cache, "no-cache");
    return new Response(JSON.stringify({ themes: ["themes/warm.css"], plugins: ["plugins/hello.js"] }), { status: 200 });
  };
  const config = await loadConfig({ fetch, ...where });
  assert.deepEqual(config.themes, ["https://mail.example.test/app/themes/warm.css"]);
  assert.deepEqual(config.plugins, [
    { path: "plugins/hello.js", url: "https://mail.example.test/app/plugins/hello.js", options: {} },
  ]);
});

test("loadConfig explains an HTTP error", async () => {
  await assert.rejects(loadConfig({ fetch: async () => new Response("", { status: 404 }), ...where }), /HTTP 404/);
});

test("loadConfig explains invalid JSON", async () => {
  await assert.rejects(loadConfig({ fetch: async () => new Response("{nope", { status: 200 }), ...where }), /isn't valid JSON/);
});

test("loadConfig explains a fetch failure", async () => {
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
