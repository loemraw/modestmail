import { test } from "node:test";
import assert from "node:assert/strict";
import { createDispatcher, keyFromEvent } from "../../web/plugins/vim/keys.js";
import { parseVimrc } from "../../web/plugins/vim/vimrc.js";

const BUILTIN_KEYS = [["j"], ["k"], ["G"], ["g", "g"], ["d", "d"]];

// A key event with these modifiers held.
function event(key, held = {}) {
  return { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...held };
}

// Timers that run only when the test fires them.
function fakeTimers() {
  const waiting = new Map();
  let nextHandle = 1;
  return {
    setTimer(callback, ms) {
      const handle = nextHandle++;
      waiting.set(handle, { callback, ms });
      return handle;
    },
    clearTimer(handle) {
      waiting.delete(handle);
    },
    waiting() {
      return [...waiting.values()].map(({ ms }) => ms);
    },
    fire() {
      assert.equal(waiting.size, 1, "one timer is waiting");
      const [[handle, { callback }]] = waiting;
      waiting.delete(handle);
      callback();
    },
  };
}

// A dispatcher with the builtins BUILTIN_KEYS (or those given) and the maps of a vimrc's lines.
// Each builtin run is recorded in ran as [keys, count], and each command as ["command", id].
function dispatcherFor({ vimrc = [], maps = parseVimrc(vimrc).maps, builtinKeys = BUILTIN_KEYS } = {}) {
  const ran = [];
  const timers = fakeTimers();
  const builtins = builtinKeys.map((keys) => ({ keys, run: (count) => ran.push([keys.join(""), count]) }));
  const dispatcher = createDispatcher({
    maps,
    timeoutlen: parseVimrc(vimrc).timeoutlen,
    builtins,
    runCommand: (id) => ran.push(["command", id]),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const press = (...keys) => keys.map((key) => dispatcher.press(key));
  return { dispatcher, press, ran, timers };
}

test("a character key is itself, a space is <Space>, and Shift and a space is <S-Space>", () => {
  for (const key of ["j", "0", ":", "}", "<", "\\", "é"]) {
    assert.equal(keyFromEvent(event(key)), key);
  }
  assert.equal(keyFromEvent(event("J", { shiftKey: true })), "J");
  assert.equal(keyFromEvent(event(":", { shiftKey: true })), ":");
  assert.equal(keyFromEvent(event(" ")), "<Space>");
  assert.equal(keyFromEvent(event(" ", { shiftKey: true })), "<S-Space>");
});

test("Ctrl with one character is <C-x>, lowercased, and with Shift or another key is nothing", () => {
  assert.equal(keyFromEvent(event("d", { ctrlKey: true })), "<C-d>");
  assert.equal(keyFromEvent(event("D", { ctrlKey: true })), "<C-d>");
  assert.equal(keyFromEvent(event("]", { ctrlKey: true })), "<C-]>");
  assert.equal(keyFromEvent(event("D", { ctrlKey: true, shiftKey: true })), null);
  assert.equal(keyFromEvent(event("Enter", { ctrlKey: true })), null);
  assert.equal(keyFromEvent(event("Control", { ctrlKey: true })), null);
});

test("any key with Meta is nothing", () => {
  assert.equal(keyFromEvent(event("k", { metaKey: true })), null);
  assert.equal(keyFromEvent(event("Enter", { metaKey: true })), null);
  assert.equal(keyFromEvent(event("{", { metaKey: true })), null);
  assert.equal(keyFromEvent(event("{", { metaKey: true, altKey: true })), null);
});

test("a symbol typed with Alt, or with Ctrl and Alt as AltGr is, is that symbol, as if no modifier were held", () => {
  assert.equal(keyFromEvent(event("{", { altKey: true })), "{");
  assert.equal(keyFromEvent(event("}", { altKey: true, shiftKey: true })), "}");
  assert.equal(keyFromEvent(event("@", { ctrlKey: true, altKey: true })), "@");
  assert.equal(keyFromEvent(event("[", { ctrlKey: true, altKey: true, shiftKey: true })), "[");
  assert.equal(keyFromEvent(event("∂", { altKey: true })), "∂");
});

test("Alt with a letter, a digit, a space or a named key is nothing", () => {
  assert.equal(keyFromEvent(event("j", { altKey: true })), null);
  assert.equal(keyFromEvent(event("å", { altKey: true })), null);
  assert.equal(keyFromEvent(event("5", { altKey: true })), null);
  assert.equal(keyFromEvent(event(" ", { altKey: true })), null);
  assert.equal(keyFromEvent(event(" ", { altKey: true, shiftKey: true })), null);
  assert.equal(keyFromEvent(event("\u00a0", { altKey: true })), null);
  assert.equal(keyFromEvent(event("d", { ctrlKey: true, altKey: true })), null);
  assert.equal(keyFromEvent(event("Enter", { altKey: true })), null);
  assert.equal(keyFromEvent(event("Dead", { altKey: true })), null);
});

test("named keys have their vim names, with <S-…> while Shift is held", () => {
  const names = {
    Enter: "<CR>",
    Escape: "<Esc>",
    Tab: "<Tab>",
    Backspace: "<BS>",
    Delete: "<Del>",
    ArrowUp: "<Up>",
    ArrowDown: "<Down>",
    ArrowLeft: "<Left>",
    ArrowRight: "<Right>",
    Home: "<Home>",
    End: "<End>",
    PageUp: "<PageUp>",
    PageDown: "<PageDown>",
    F1: "<F1>",
    F12: "<F12>",
  };
  for (const [key, token] of Object.entries(names)) {
    assert.equal(keyFromEvent(event(key)), token, key);
  }
  assert.equal(keyFromEvent(event("Tab", { shiftKey: true })), "<S-Tab>");
  assert.equal(keyFromEvent(event("Enter", { shiftKey: true })), "<S-CR>");
  assert.equal(keyFromEvent(event("F5", { shiftKey: true })), "<S-F5>");
});

test("keys that are neither characters nor named keys are nothing", () => {
  for (const key of ["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead", "Unidentified", "F13", "Insert", ""]) {
    assert.equal(keyFromEvent(event(key)), null, key);
  }
});

test("a builtin's key runs it without a count, and is taken", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("j", "G"), [true, true]);
  assert.deepEqual(ran, [["j", null], ["G", null]]);
});

test("a key nothing uses isn't taken", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("x", "<Space>", "<CR>", "<Esc>", "0"), [false, false, false, false, false]);
  assert.deepEqual(ran, []);
});

test("a count before a builtin's keys is given to it, and 0 continues a count", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("3", "j", "1", "0", "k", "2", "0", "5", "G"), Array(9).fill(true));
  assert.deepEqual(ran, [["j", 3], ["k", 10], ["G", 205]]);
});

test("a count stops at 9999", () => {
  const { press, ran } = dispatcherFor();
  press("9", "9", "9", "9", "9", "1", "j");
  assert.deepEqual(ran, [["j", 9999]]);
});

test("gg waits for its second key as long as it takes, with a count before it", () => {
  const { press, ran, timers } = dispatcherFor();
  assert.deepEqual(press("g"), [true]);
  assert.deepEqual(ran, []);
  assert.deepEqual(timers.waiting(), []);
  assert.deepEqual(press("g", "5", "g", "g"), [true, true, true, true]);
  assert.deepEqual(ran, [["gg", null], ["gg", 5]]);
});

test("a digit after a builtin's first key isn't a count", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("d", "2", "d"), [true, true, true]);
  assert.deepEqual(ran, []);
  press("d");
  assert.deepEqual(ran, [["dd", 2]]);
});

test("a key that ends no builtin starts again as a first key", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("g", "j"), [true, true]);
  assert.deepEqual(ran, [["j", null]]);
  assert.deepEqual(press("g", "3", "j"), [true, true, true]);
  assert.deepEqual(ran, [["j", null], ["j", 3]]);
});

test("a count before a key nothing uses is dropped, and the key isn't taken", () => {
  const { press, ran } = dispatcherFor();
  assert.deepEqual(press("3", "x", "j"), [true, false, true]);
  assert.deepEqual(press("g", "x"), [true, false]);
  assert.deepEqual(press("4", "d", "x", "k"), [true, true, false, true]);
  assert.deepEqual(ran, [["j", null], ["k", null]]);
});

test("a nnoremap map's keys go to the builtins as they are", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap n j", "nnoremap j k", "nnoremap k j", "nnoremap e gg"] });
  assert.deepEqual(press("n", "j", "k", "e"), [true, true, true, true]);
  assert.deepEqual(ran, [["j", null], ["k", null], ["j", null], ["gg", null]]);
});

test("a nmap map's keys are mapped again", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nmap n m", "nmap m j", "nnoremap q m"] });
  assert.deepEqual(press("n", "q"), [true, true]);
  assert.deepEqual(ran, [["j", null]]);
});

test("a <Space> map isn't Shift and Space, which has a map of its own", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap <Space> j", "nnoremap <S-Space> 3k"] });
  assert.deepEqual(press("<S-Space>", "<Space>"), [true, true]);
  assert.deepEqual(ran, [["k", 3], ["j", null]]);
  assert.deepEqual(dispatcherFor({ vimrc: ["nnoremap <Space> j"] }).press("<S-Space>"), [false]);
});

test("a count before a map is given to the builtin its keys run", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap n j", "nmap e gg"] });
  press("3", "n", "1", "2", "e");
  assert.deepEqual(ran, [["j", 3], ["gg", 12]]);
});

test("a map's keys that start a longer map wait for timeoutlen, restarted by each key", () => {
  const { press, ran, timers } = dispatcherFor({ vimrc: ["set tm=300", "nnoremap ,ab j"] });
  assert.deepEqual(press(","), [true]);
  assert.deepEqual(timers.waiting(), [300]);
  assert.deepEqual(press("a"), [true]);
  assert.deepEqual(timers.waiting(), [300]);
  assert.deepEqual(press("b"), [true]);
  assert.deepEqual(timers.waiting(), []);
  assert.deepEqual(ran, [["j", null]]);
});

test("at the timeout, a map that the keys complete runs", () => {
  const { press, ran, timers } = dispatcherFor({ vimrc: ["nnoremap ,a j", "nnoremap ,ab k"] });
  assert.deepEqual(press(",", "a"), [true, true]);
  assert.deepEqual(ran, []);
  timers.fire();
  assert.deepEqual(ran, [["j", null]]);
  press("b");
  assert.deepEqual(ran, [["j", null]]);
});

test("at the timeout, keys that only start a map go to the builtins", () => {
  const { press, ran, timers } = dispatcherFor({ vimrc: ["nnoremap gx k", "nnoremap 3j G"] });
  assert.deepEqual(press("g"), [true]);
  timers.fire();
  assert.deepEqual(ran, []);
  assert.deepEqual(press("g"), [true]);
  timers.fire();
  assert.deepEqual(ran, [["gg", null]]);
  press("3");
  timers.fire();
  press("j");
  assert.deepEqual(ran, [["gg", null], ["j", 3]]);
});

test("keys that stop matching a map and start no map go on: the first to the builtins, the rest as if typed again", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap ab G", "nnoremap bc gg"] });
  assert.deepEqual(press("a", "j"), [true, true]);
  assert.deepEqual(ran, [["j", null]]);
  assert.deepEqual(press("a", "z"), [true, false]);
  assert.deepEqual(press("a", "a", "b"), [true, true, true]);
  assert.deepEqual(ran, [["j", null], ["G", null]]);
  assert.deepEqual(press("b", "b", "c"), [true, true, true]);
  assert.deepEqual(ran, [["j", null], ["G", null], ["gg", null]]);

  const startingWithABuiltin = dispatcherFor({ vimrc: ["nnoremap jx G"] });
  assert.deepEqual(startingWithABuiltin.press("j", "k"), [true, true]);
  assert.deepEqual(startingWithABuiltin.ran, [["j", null], ["k", null]]);
});

test("keys that stop matching a map run the longest map they start with, then go on as if typed again", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap a k", "nnoremap ax j", "nnoremap bc gg"] });
  assert.deepEqual(press("a", "j"), [true, true]);
  assert.deepEqual(ran, [["k", null], ["j", null]]);
  assert.deepEqual(press("a", "z"), [true, false]);
  assert.deepEqual(ran, [["k", null], ["j", null], ["k", null]]);
  assert.deepEqual(press("a", "b", "c"), [true, true, true]);
  assert.deepEqual(ran, [["k", null], ["j", null], ["k", null], ["k", null], ["gg", null]]);
  assert.deepEqual(press("a", "x"), [true, true]);
  assert.deepEqual(ran, [["k", null], ["j", null], ["k", null], ["k", null], ["gg", null], ["j", null]]);
});

test("of three keys that stop matching a longer map, a map of the first runs, then the second and third go on", () => {
  const { press, ran, timers } = dispatcherFor({
    vimrc: ["nnoremap a j", "nnoremap abc G"],
    builtinKeys: [...BUILTIN_KEYS, ["x"]],
  });
  assert.deepEqual(press("a", "b"), [true, true]);
  assert.deepEqual(ran, []);
  assert.deepEqual(press("x"), [true]);
  assert.deepEqual(ran, [["j", null], ["x", null]]);
  assert.deepEqual(timers.waiting(), []);
  assert.deepEqual(press("a", "b", "y"), [true, true, false]);
  assert.deepEqual(ran, [["j", null], ["x", null], ["j", null]]);
});

test("at the timeout, keys that only start a map run the longest map they start with, then go on", () => {
  const { press, ran, timers } = dispatcherFor({ vimrc: ["nnoremap a j", "nnoremap abc G", "nnoremap bd k"] });
  press("a", "b");
  timers.fire();
  assert.deepEqual(ran, [["j", null]]);
  assert.deepEqual(timers.waiting(), [1000]);
  press("d");
  assert.deepEqual(ran, [["j", null], ["k", null]]);
});

test("keys that stop matching a map reach the builtins as typed, digits as counts", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap ab G"] });
  press("4", "a", "j");
  assert.deepEqual(ran, [["j", null]]);
  press("2", "a", "4", "j");
  assert.deepEqual(ran, [["j", null], ["j", 4]]);
  press("5", "g", "a", "g");
  assert.deepEqual(ran, [["j", null], ["j", 4]]);
});

test("a map to a command runs it, dropping any count and waiting keys", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap <leader>i :go-to-inbox<CR>"] });
  assert.deepEqual(press("3", "\\", "i"), [true, true, true]);
  assert.deepEqual(ran, [["command", "go-to-inbox"]]);
  press("j", "g", "\\", "i", "g");
  assert.deepEqual(ran, [["command", "go-to-inbox"], ["j", null], ["command", "go-to-inbox"]]);
});

test("a map to <Nop> does nothing, takes its keys, and drops any count and waiting keys", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap j <Nop>", "nmap x <Nop>"] });
  assert.deepEqual(press("j", "3", "x", "k", "g", "x", "g"), Array(7).fill(true));
  assert.deepEqual(ran, [["k", null]]);
});

test("a nmap whose keys start with its lhs runs those keys unmapped", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nmap j jk", "nmap k G"] });
  assert.deepEqual(press("2", "j"), [true, true]);
  assert.deepEqual(ran, [["j", 2], ["G", null]]);
});

// Maps k1 → k2 → … → kn, then kn to j without mapping: n expansions for one key.
function chainOfMaps(length) {
  const maps = Array.from({ length: length - 1 }, (_, index) => ({
    lhs: [`k${index + 1}`],
    rhs: { keys: [`k${index + 2}`] },
    noremap: false,
  }));
  return [...maps, { lhs: [`k${length}`], rhs: { keys: ["j"] }, noremap: true }];
}

test("one key may expand maps 100 times", () => {
  const { press, ran } = dispatcherFor({ maps: chainOfMaps(100) });
  assert.deepEqual(press("k1", "k1"), [true, true]);
  assert.deepEqual(ran, [["j", null], ["j", null]]);
});

test("past 100 expansions for one key, what is left of the expansion is dropped", () => {
  const { press, ran } = dispatcherFor({ maps: chainOfMaps(101) });
  assert.deepEqual(press("k1"), [true]);
  assert.deepEqual(ran, []);
  assert.deepEqual(press("k2"), [true]);
  assert.deepEqual(ran, [["j", null]]);
});

test("at the timeout, keys may expand maps 100 times, and past that what is left is dropped", () => {
  const waitingForX = { lhs: ["k1", "x"], rhs: { keys: ["G"] }, noremap: true };
  const hundred = dispatcherFor({ maps: [...chainOfMaps(100), waitingForX] });
  hundred.press("k1");
  hundred.timers.fire();
  assert.deepEqual(hundred.ran, [["j", null]]);

  const hundredAndOne = dispatcherFor({ maps: [...chainOfMaps(101), waitingForX] });
  hundredAndOne.press("k1");
  hundredAndOne.timers.fire();
  assert.deepEqual(hundredAndOne.ran, []);
  assert.deepEqual(hundredAndOne.timers.waiting(), []);
});

test("maps that expand to each other stop and drop the rest of their keys", () => {
  const { press, ran } = dispatcherFor({ vimrc: ["nmap a bj", "nmap b aj"] });
  assert.deepEqual(press("a"), [true]);
  assert.deepEqual(ran, []);
  assert.deepEqual(press("j"), [true]);
  assert.deepEqual(ran, [["j", null]]);
});

test("<Esc> drops a count, a builtin's waiting keys and a map's waiting keys, and is taken", () => {
  const { press, ran, timers } = dispatcherFor({ vimrc: ["nnoremap ,a k"] });
  assert.deepEqual(press("3", "<Esc>", "j"), [true, true, true]);
  assert.deepEqual(press("g", "<Esc>", "g"), [true, true, true]);
  assert.deepEqual(press(",", "<Esc>"), [true, true]);
  assert.deepEqual(timers.waiting(), []);
  assert.deepEqual(press("a"), [false]);
  assert.deepEqual(ran, [["j", null]]);
});

test("<Esc> with nothing waiting goes through the maps and builtins like any key", () => {
  assert.deepEqual(dispatcherFor().press("<Esc>"), [false]);
  const { press, ran } = dispatcherFor({ vimrc: ["nnoremap <Esc> G"] });
  assert.deepEqual(press("<Esc>"), [true]);
  assert.deepEqual(ran, [["G", null]]);
});

test("reset drops a count, waiting keys and the timer", () => {
  const { dispatcher, press, ran, timers } = dispatcherFor({ vimrc: ["nnoremap ,a k"] });
  press("3", "g");
  dispatcher.reset();
  press("g");
  press(",");
  dispatcher.reset();
  assert.deepEqual(timers.waiting(), []);
  assert.deepEqual(press("a", "j"), [false, true]);
  assert.deepEqual(ran, [["j", null]]);
});
