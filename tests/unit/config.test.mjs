import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, normaliseConfig } from "../../web/core/config.js";

const where = { configUrl: "https://mail.example.test/app/config.json" };

test("an empty config gets only the default theme", () => {
  assert.deepEqual(normaliseConfig({}, where), {
    themes: ["https://mail.example.test/app/themes/default.css"],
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

test("config.json that isn't an object is refused", () => {
  assert.throws(() => normaliseConfig([], where), /must hold a JSON object/);
  assert.throws(() => normaliseConfig(null, where), /must hold a JSON object/);
});

test("loadConfig fetches config.json without the cache and normalises it", async () => {
  const fetch = async (url, options) => {
    assert.equal(url, where.configUrl);
    assert.equal(options.cache, "no-cache");
    return new Response(JSON.stringify({ themes: ["themes/warm.css"] }), { status: 200 });
  };
  const config = await loadConfig({ fetch, ...where });
  assert.deepEqual(config.themes, ["https://mail.example.test/app/themes/warm.css"]);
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
