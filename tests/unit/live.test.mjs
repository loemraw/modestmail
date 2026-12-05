import { test } from "node:test";
import assert from "node:assert/strict";
import { RETRY_FIRST_MS, RETRY_MAX_MS, startLiveUpdates } from "../../web/core/live.js";

const url = "https://mail.example.test/jmap/eventsource/?types=Email&closeafter=no&ping=30";

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closed = false;
    this.listeners = {};
  }

  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  emit(type, fields = {}) {
    for (const listener of this.listeners[type] ?? []) {
      listener({ type, ...fields });
    }
  }

  open() {
    this.readyState = 1;
    this.emit("open");
  }

  state(changed) {
    this.emit("state", { data: JSON.stringify({ "@type": "StateChange", changed }) });
  }

  // The connection failed for good: the source won't try again by itself.
  fail() {
    this.readyState = 2;
    this.emit("error");
  }

  // The connection dropped: the source is trying again by itself.
  drop() {
    this.readyState = 0;
    this.emit("error");
  }
}

class FakeTimers {
  constructor() {
    this.pending = new Map();
    this.nextId = 1;
  }

  setTimeout = (callback, delay) => {
    const id = this.nextId++;
    this.pending.set(id, { callback, delay });
    return id;
  };

  clearTimeout = (id) => {
    this.pending.delete(id);
  };

  delays() {
    return [...this.pending.values()].map(({ delay }) => delay);
  }

  runAll() {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const { callback } of due) {
      callback();
    }
  }
}

// Lets settled promises' callbacks run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

function start({ refresh } = {}) {
  const sources = [];
  const timers = new FakeTimers();
  const refreshes = { count: 0 };
  const live = startLiveUpdates({
    url,
    accountId: "a1",
    createEventSource: (sourceUrl) => {
      const source = new FakeEventSource(sourceUrl);
      sources.push(source);
      return source;
    },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    refresh:
      refresh ??
      (async () => {
        refreshes.count += 1;
      }),
  });
  return { live, sources, timers, refreshes, latest: () => sources.at(-1) };
}

// A refresh that stays running until the test lets it end.
function heldRefresh() {
  const runs = [];
  const refresh = () =>
    new Promise((resolve, reject) => {
      runs.push({ resolve, reject });
    });
  return { refresh, runs };
}

test("startLiveUpdates opens the event source at the URL at once", () => {
  const { sources } = start();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, url);
});

test("each open of the event source refreshes", async () => {
  const { latest, refreshes } = start();
  assert.equal(refreshes.count, 0);
  latest().open();
  await settle();
  assert.equal(refreshes.count, 1);
  latest().drop();
  latest().open();
  await settle();
  assert.equal(refreshes.count, 2);
});

test("a state change naming Email for the account refreshes", async () => {
  const { latest, refreshes } = start();
  latest().state({ a1: { Email: "s2", Mailbox: "m2" } });
  await settle();
  assert.equal(refreshes.count, 1);
});

test("a state change for another account doesn't refresh", async () => {
  const { latest, refreshes } = start();
  latest().state({ a2: { Email: "s2" } });
  await settle();
  assert.equal(refreshes.count, 0);
});

test("a state change naming only other types doesn't refresh", async () => {
  const { latest, refreshes } = start();
  latest().state({ a1: { Mailbox: "m2", Thread: "t2" } });
  await settle();
  assert.equal(refreshes.count, 0);
});

test("a state event that isn't a StateChange or isn't JSON doesn't refresh", async () => {
  const { latest, refreshes } = start();
  for (const data of ["{not json", "", "null", "[]", '"Email"', JSON.stringify({ "@type": "Other", changed: { a1: { Email: "s2" } } })]) {
    latest().emit("state", { data });
  }
  latest().emit("state", { data: JSON.stringify({ "@type": "StateChange", changed: { a1: "Email" } }) });
  latest().emit("state", { data: JSON.stringify({ "@type": "StateChange" }) });
  await settle();
  assert.equal(refreshes.count, 0);
});

test("a ping doesn't refresh", async () => {
  const { latest, refreshes } = start();
  latest().emit("ping", { data: JSON.stringify({ interval: 30 }) });
  await settle();
  assert.equal(refreshes.count, 0);
});

test("three changes during a running refresh cause exactly one more", async () => {
  const { refresh, runs } = heldRefresh();
  const { latest } = start({ refresh });
  latest().open();
  assert.equal(runs.length, 1);
  latest().state({ a1: { Email: "s2" } });
  latest().state({ a1: { Email: "s3" } });
  latest().state({ a1: { Email: "s4" } });
  await settle();
  assert.equal(runs.length, 1);

  runs[0].resolve();
  await settle();
  assert.equal(runs.length, 2);
  runs[1].resolve();
  await settle();
  assert.equal(runs.length, 2);

  latest().state({ a1: { Email: "s5" } });
  await settle();
  assert.equal(runs.length, 3);
});

test("a rejected refresh doesn't stop later ones", async () => {
  const { refresh, runs } = heldRefresh();
  const { latest } = start({ refresh });
  latest().open();
  latest().state({ a1: { Email: "s2" } });
  runs[0].reject(new Error("network down"));
  await settle();
  assert.equal(runs.length, 2);
  runs[1].reject(new Error("network down"));
  await settle();

  latest().state({ a1: { Email: "s3" } });
  await settle();
  assert.equal(runs.length, 3);
});

test("a closed event source is opened again after 1 s, then 2 s, then 4 s, up to 60 s", () => {
  const { sources, timers, latest } = start();
  const delays = [];
  for (let attempt = 0; attempt < 9; attempt += 1) {
    const failed = latest();
    failed.fail();
    assert.ok(failed.closed);
    assert.equal(sources.length, attempt + 1, "no new source before the wait");
    delays.push(...timers.delays());
    timers.runAll();
    assert.equal(sources.length, attempt + 2);
    assert.equal(latest().url, url);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(RETRY_FIRST_MS, 1000);
  assert.equal(RETRY_MAX_MS, 60000);
});

test("an open event source resets the wait to 1 s", () => {
  const { timers, latest } = start();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    latest().fail();
    timers.runAll();
  }
  latest().open();
  latest().fail();
  assert.deepEqual(timers.delays(), [RETRY_FIRST_MS]);
});

test("an error while the event source is connecting opens no new source", () => {
  const { sources, timers, latest } = start();
  latest().open();
  latest().drop();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].closed, false);
  assert.deepEqual(timers.delays(), []);
});

test("stop closes the event source", () => {
  const { live, sources } = start();
  live.stop();
  assert.ok(sources[0].closed);
});

test("stop cancels a pending reconnection", () => {
  const { live, sources, timers, latest } = start();
  latest().fail();
  assert.equal(timers.delays().length, 1);
  live.stop();
  assert.deepEqual(timers.delays(), []);
  timers.runAll();
  assert.equal(sources.length, 1);
});

test("nothing refreshes after stop, not even the refresh queued behind a running one", async () => {
  const { refresh, runs } = heldRefresh();
  const { live, latest } = start({ refresh });
  const source = latest();
  source.open();
  source.state({ a1: { Email: "s2" } });
  live.stop();
  runs[0].resolve();
  await settle();
  source.open();
  source.state({ a1: { Email: "s3" } });
  await settle();
  assert.equal(runs.length, 1);
});

test("events from a replaced event source are ignored", async () => {
  const { sources, timers, refreshes, latest } = start();
  const replaced = latest();
  replaced.fail();
  timers.runAll();
  assert.equal(sources.length, 2);

  replaced.open();
  replaced.state({ a1: { Email: "s2" } });
  replaced.fail();
  await settle();
  assert.equal(refreshes.count, 0);
  assert.deepEqual(timers.delays(), []);
  assert.equal(sources.length, 2);

  latest().open();
  await settle();
  assert.equal(refreshes.count, 1);
});
