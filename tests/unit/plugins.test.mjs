import { test } from "node:test";
import assert from "node:assert/strict";
import { PLUGIN_TIME_LIMIT_MS, pluginProblem, startPlugins } from "../../web/core/plugins.js";

const TOOK_TOO_LONG = "it took longer than 10 seconds to start";
const CANT_BE_SHOWN = "it failed with a value that can't be shown";

const plugin = (name, options = {}) => ({
  path: `plugins/${name}.js`,
  url: `https://mail.example.test/plugins/${name}.js`,
  options,
});

// An importModule that answers each plugin's URL with the module, or the error, given for its name.
function importing(modulesByName) {
  return async (url) => {
    const answer = modulesByName[url.match(/\/plugins\/(.+)\.js$/)[1]];
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  };
}

const never = () => new Promise(() => {});

// Starts the plugins with the dependencies given, and fakes for the rest: an empty API object
// and a wait that never ends. problems collects what's reported, in order.
function start(plugins, given) {
  const problems = [];
  const started = startPlugins(plugins, {
    createApi: () => ({}),
    reportProblem: (problem) => problems.push(problem),
    wait: never,
    ...given,
  });
  return { started, problems };
}

// A wait that ends only when the test ends it: each call is kept in calls as { ms, end }.
function controlledWait() {
  const calls = [];
  const wait = (ms) => new Promise((resolve) => calls.push({ ms, end: resolve }));
  return { wait, calls };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function until(condition) {
  for (let turn = 0; turn < 100; turn += 1) {
    if (condition()) {
      return;
    }
    await nextTurn();
  }
  assert.fail("the condition never held");
}

const throwing = (value) => ({
  default: () => {
    throw value;
  },
});

test("every import starts at once, and a setup waits only for its own import and the setups before it", async () => {
  const plugins = [plugin("a"), plugin("b"), plugin("c")];
  const imports = new Map(plugins.map(({ url }) => [url, deferred()]));
  const asked = [];
  const ran = [];
  const { started } = start(plugins, {
    importModule: (url) => {
      asked.push(url);
      return imports.get(url).promise;
    },
  });

  assert.deepEqual(asked, plugins.map(({ url }) => url));
  imports.get(plugins[0].url).resolve({ default: () => ran.push("a") });
  await nextTurn();
  assert.deepEqual(ran, ["a"]);
  imports.get(plugins[2].url).resolve({ default: () => ran.push("c") });
  await nextTurn();
  assert.deepEqual(ran, ["a"]);
  imports.get(plugins[1].url).resolve({ default: () => ran.push("b") });
  await started;
  assert.deepEqual(ran, ["a", "b", "c"]);
});

test("setups run in config order even when imports finish in reverse", async () => {
  const plugins = [plugin("a"), plugin("b"), plugin("c")];
  const imports = new Map(plugins.map(({ url }) => [url, deferred()]));
  const ran = [];
  const { started, problems } = start(plugins, { importModule: (url) => imports.get(url).promise });

  for (const { path, url } of [...plugins].reverse()) {
    imports.get(url).resolve({ default: () => ran.push(path) });
    await nextTurn();
  }
  await started;

  assert.deepEqual(problems, []);
  assert.deepEqual(ran, ["plugins/a.js", "plugins/b.js", "plugins/c.js"]);
});

test("each setup waits for the one before it to finish", async () => {
  const steps = [];
  const slow = async () => {
    steps.push("a starts");
    await nextTurn();
    await nextTurn();
    steps.push("a finishes");
  };
  const { started, problems } = start([plugin("a"), plugin("b")], {
    importModule: importing({ a: { default: slow }, b: { default: () => steps.push("b starts") } }),
  });
  await started;

  assert.deepEqual(problems, []);
  assert.deepEqual(steps, ["a starts", "a finishes", "b starts"]);
});

test("each plugin gets its own API object and its own options", async () => {
  const plugins = [plugin("a", { greeting: "Hello" }), plugin("b"), plugin("c", { greeting: "Hi" })];
  const created = [];
  const calls = [];
  const record = (name) => ({ default: (api, options) => calls.push({ name, api, options }) });

  await start(plugins, {
    importModule: importing({ a: record("a"), b: record("b"), c: record("c") }),
    createApi: (entry) => {
      created.push(entry);
      return { for: entry.path };
    },
  }).started;

  assert.deepEqual(created, plugins);
  assert.deepEqual(calls, [
    { name: "a", api: { for: "plugins/a.js" }, options: { greeting: "Hello" } },
    { name: "b", api: { for: "plugins/b.js" }, options: {} },
    { name: "c", api: { for: "plugins/c.js" }, options: { greeting: "Hi" } },
  ]);
  assert.equal(new Set(calls.map(({ api }) => api)).size, 3);
  assert.equal(calls[0].options, plugins[0].options);
});

test("each kind of failure is reported with the plugin's path, in config order", async () => {
  const names = ["missing", "no-default", "not-a-function", "throws", "rejects", "works"];
  const { started, problems } = start(names.map((name) => plugin(name)), {
    importModule: importing({
      missing: new TypeError("Failed to fetch dynamically imported module"),
      "no-default": { setUp: () => {} },
      "not-a-function": { default: { setUp: () => {} } },
      throws: throwing(new Error("No greeting configured.")),
      rejects: {
        default: async () => {
          throw new RangeError("Too many greetings.");
        },
      },
      works: { default: () => {} },
    }),
  });
  const returned = await started;

  assert.equal(returned, undefined);
  assert.deepEqual(problems, [
    { path: "plugins/missing.js", message: "Failed to fetch dynamically imported module" },
    { path: "plugins/no-default.js", message: "it doesn't export a function as its default" },
    { path: "plugins/not-a-function.js", message: "it doesn't export a function as its default" },
    { path: "plugins/throws.js", message: "No greeting configured." },
    { path: "plugins/rejects.js", message: "Too many greetings." },
  ]);
});

test("a thrown value's message is an Error's message or name, else its message property, else the value as a string", async () => {
  const cases = [
    [new Error("No greeting configured."), "No greeting configured."],
    [new RangeError(""), "RangeError"],
    [Object.assign(new Error(""), { name: "GreetingError" }), "GreetingError"],
    [{ message: "Not an Error, but it says why." }, "Not an Error, but it says why."],
    [{ message: 42 }, "[object Object]"],
    ["just a string", "just a string"],
    [42, "42"],
    [undefined, "undefined"],
    [null, "null"],
    [Symbol("odd"), "Symbol(odd)"],
    [Object.create(null), CANT_BE_SHOWN],
    [
      {
        toString() {
          throw new Error("Not today.");
        },
      },
      CANT_BE_SHOWN,
    ],
  ];
  const modules = Object.fromEntries(cases.map(([thrown], index) => [`case-${index}`, throwing(thrown)]));
  const { started, problems } = start(
    cases.map((_, index) => plugin(`case-${index}`)),
    { importModule: importing(modules) },
  );
  await started;

  assert.deepEqual(
    problems.map(({ message }) => message),
    cases.map(([, message]) => message),
  );
});

test("an import that rejects with an object that isn't an Error is reported with its message", async () => {
  const { started, problems } = start([plugin("odd")], {
    importModule: () => Promise.reject({ message: "Couldn't load it." }),
  });
  await started;

  assert.deepEqual(problems, [{ path: "plugins/odd.js", message: "Couldn't load it." }]);
});

test("a plugin that doesn't start doesn't stop the plugins after it", async () => {
  const ran = [];
  const { started, problems } = start([plugin("missing"), plugin("throws"), plugin("works")], {
    importModule: importing({
      missing: new Error("Not found"),
      throws: throwing(new Error("Broken")),
      works: { default: () => ran.push("works") },
    }),
  });
  await started;

  assert.equal(problems.length, 2);
  assert.deepEqual(ran, ["works"]);
});

test("a plugin that throws a value with no string form doesn't stop the next plugin", async () => {
  const ran = [];
  const { started, problems } = start([plugin("odd"), plugin("works")], {
    importModule: importing({ odd: throwing(Object.create(null)), works: { default: () => ran.push("works") } }),
  });
  await started;

  assert.deepEqual(problems, [{ path: "plugins/odd.js", message: CANT_BE_SHOWN }]);
  assert.deepEqual(ran, ["works"]);
});

test("an API object that can't be made is reported and doesn't stop the next plugin", async () => {
  const ran = [];
  const { started, problems } = start([plugin("first"), plugin("second")], {
    importModule: importing({ first: { default: () => ran.push("first") }, second: { default: () => ran.push("second") } }),
    createApi: (entry) => {
      if (entry.path === "plugins/first.js") {
        throw new Error("No API today.");
      }
      return {};
    },
  });
  await started;

  assert.deepEqual(problems, [{ path: "plugins/first.js", message: "No API today." }]);
  assert.deepEqual(ran, ["second"]);
});

test("a plugin that doesn't start is reported before a later plugin's setup finishes", async () => {
  const events = [];
  const release = deferred();
  const started = startPlugins([plugin("missing"), plugin("slow")], {
    importModule: importing({
      missing: new Error("Not found"),
      slow: {
        default: async () => {
          events.push("slow starts");
          await release.promise;
          events.push("slow finishes");
        },
      },
    }),
    createApi: () => ({}),
    reportProblem: ({ path }) => events.push(`reported ${path}`),
    wait: never,
  });

  await until(() => events.includes("slow starts"));
  assert.deepEqual(events, ["reported plugins/missing.js", "slow starts"]);
  release.resolve();
  await started;
  assert.deepEqual(events, ["reported plugins/missing.js", "slow starts", "slow finishes"]);
});

test("a later import that fails is reported at once, while an earlier plugin's setup is still running", async () => {
  const events = [];
  const release = deferred();
  const started = startPlugins([plugin("slow"), plugin("missing")], {
    importModule: importing({
      slow: {
        default: async () => {
          events.push("slow starts");
          await release.promise;
          events.push("slow finishes");
        },
      },
      missing: new Error("Not found"),
    }),
    createApi: () => ({}),
    reportProblem: ({ path }) => events.push(`reported ${path}`),
    wait: never,
  });

  await until(() => events.includes("slow starts") && events.includes("reported plugins/missing.js"));
  assert.ok(!events.includes("slow finishes"));
  release.resolve();
  await started;
  assert.deepEqual(events.filter((event) => event !== "slow starts"), ["reported plugins/missing.js", "slow finishes"]);
});

test("an import that takes too long is reported once the time limit passes, and the next plugin still starts", async () => {
  const { wait, calls } = controlledWait();
  const events = [];
  const started = startPlugins([plugin("hangs"), plugin("works")], {
    importModule: importing({ hangs: never(), works: { default: () => events.push("works starts") } }),
    createApi: () => ({}),
    reportProblem: (problem) => events.push(problem),
    wait,
  });

  // One wait for each import, both from the start.
  await until(() => calls.length === 2);
  await nextTurn();
  assert.deepEqual(events, []);
  assert.equal(calls[0].ms, PLUGIN_TIME_LIMIT_MS);
  calls[0].end();
  await started;

  assert.equal(PLUGIN_TIME_LIMIT_MS, 10_000);
  assert.deepEqual(events, [{ path: "plugins/hangs.js", message: TOOK_TOO_LONG }, "works starts"]);
});

test("imports that never load are all given up on after one round of waiting", async () => {
  const { wait, calls } = controlledWait();
  let finished = false;
  const { started, problems } = start([plugin("a"), plugin("b"), plugin("c")], { importModule: never, wait });
  started.then(() => {
    finished = true;
  });

  await nextTurn();
  assert.deepEqual(calls.map(({ ms }) => ms), [PLUGIN_TIME_LIMIT_MS, PLUGIN_TIME_LIMIT_MS, PLUGIN_TIME_LIMIT_MS]);
  for (const call of calls) {
    call.end();
  }
  await until(() => finished);

  assert.equal(calls.length, 3);
  assert.deepEqual(problems, [
    { path: "plugins/a.js", message: TOOK_TOO_LONG },
    { path: "plugins/b.js", message: TOOK_TOO_LONG },
    { path: "plugins/c.js", message: TOOK_TOO_LONG },
  ]);
});

test("a setup that takes too long is reported once the time limit passes, and the next plugin still starts", async () => {
  const { wait, calls } = controlledWait();
  const events = [];
  const hung = deferred();
  const started = startPlugins([plugin("hangs"), plugin("works")], {
    importModule: importing({
      hangs: {
        default: () => {
          events.push("hangs starts");
          return hung.promise;
        },
      },
      works: { default: () => events.push("works starts") },
    }),
    createApi: () => ({}),
    reportProblem: (problem) => events.push(problem),
    wait,
  });

  // The first two waits were the imports', which the imports won.
  await until(() => calls.length === 3);
  await nextTurn();
  assert.deepEqual(events, ["hangs starts"]);
  assert.equal(calls[2].ms, PLUGIN_TIME_LIMIT_MS);
  calls[2].end();
  await started;

  assert.deepEqual(events, ["hangs starts", { path: "plugins/hangs.js", message: TOOK_TOO_LONG }, "works starts"]);
});

test("a setup that fails after its time ran out isn't reported again", async () => {
  const { wait, calls } = controlledWait();
  const hung = deferred();
  const { started, problems } = start([plugin("hangs")], {
    importModule: importing({ hangs: { default: () => hung.promise } }),
    wait,
  });

  await until(() => calls.length === 2);
  calls[1].end();
  await started;
  hung.reject(new Error("Too late."));
  await nextTurn();

  assert.deepEqual(problems, [{ path: "plugins/hangs.js", message: TOOK_TOO_LONG }]);
});

test("no plugins start nothing and report nothing", async () => {
  const { started, problems } = start([], {
    importModule: () => assert.fail("nothing should be imported"),
    createApi: () => assert.fail("no API should be made"),
  });

  assert.equal(await started, undefined);
  assert.deepEqual(problems, []);
});

test("pluginProblem names the plugin and says why it didn't start", () => {
  assert.equal(
    pluginProblem({ path: "plugins/hello.js", message: "No greeting configured." }),
    "The plugin plugins/hello.js didn't start: No greeting configured.",
  );
});
