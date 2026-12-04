import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activatesWithEnter,
  chordFromEvent,
  createKeyDispatcher,
  hasCommandModifier,
  isTypingTarget,
  normaliseShortcut,
  shortcutsByCommand,
} from "../../web/core/keys.js";

const elsewhere = { apple: false };
const apple = { apple: true };

function keydown(key, { ctrl = false, alt = false, shift = false, meta = false, target = { tagName: "BODY" }, code = "" } = {}) {
  return {
    key,
    code,
    ctrlKey: ctrl,
    altKey: alt,
    shiftKey: shift,
    metaKey: meta,
    target,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

// A dispatcher over `bindings` (shortcut → command id) with a clock the test moves.
function dispatcherFor(bindings, { platform = elsewhere, paletteOpen = false, refuse = [] } = {}) {
  const shortcuts = new Map(Object.entries(bindings).map(([keys, commandId]) => [normaliseShortcut(keys, platform), { commandId }]));
  const ran = [];
  const clock = { time: 0 };
  const dispatcher = createKeyDispatcher({
    shortcuts: () => shortcuts,
    runCommand(commandId) {
      if (refuse.includes(commandId)) {
        return false;
      }
      ran.push(commandId);
      return true;
    },
    isPaletteOpen: () => paletteOpen,
    now: () => clock.time,
    apple: platform.apple,
  });
  return {
    press: (event) => (dispatcher.handleKeydown(event), event),
    pressInFrame: (event) => (dispatcher.handleFrameKeydown(event), event),
    ran,
    clock,
  };
}

test("normalising puts modifiers in one order and letters in lower case", () => {
  assert.equal(normaliseShortcut("shift+ctrl+K", elsewhere), "Ctrl+Shift+k");
  assert.equal(normaliseShortcut("Meta+Alt+x", elsewhere), "Alt+Meta+x");
  assert.equal(normaliseShortcut("enter", elsewhere), "Enter");
  assert.equal(normaliseShortcut("arrowdown", elsewhere), "ArrowDown");
  assert.equal(normaliseShortcut("G I", elsewhere), "g i");
  assert.equal(normaliseShortcut("Ctrl++", elsewhere), "Ctrl++");
  assert.equal(normaliseShortcut("space", elsewhere), "Space");
});

test("normalising refuses what it can't read", () => {
  assert.throws(() => normaliseShortcut("Hyper+k", elsewhere), /unknown modifier "Hyper"/);
  assert.throws(() => normaliseShortcut("PageDown", elsewhere), /unknown key "PageDown"/);
  assert.throws(() => normaliseShortcut("g  i", elsewhere), /two spaces/);
  assert.throws(() => normaliseShortcut("", elsewhere), /non-empty/);
});

test("Mod is Meta on Apple platforms and Ctrl elsewhere", () => {
  assert.equal(normaliseShortcut("Mod+k", apple), "Meta+k");
  assert.equal(normaliseShortcut("Mod+k", elsewhere), "Ctrl+k");
  assert.equal(normaliseShortcut("Mod+k", elsewhere), normaliseShortcut("Ctrl+k", elsewhere));

  const onApple = dispatcherFor({ "Mod+k": "palette" }, { platform: apple });
  onApple.press(keydown("k", { meta: true }));
  onApple.press(keydown("k", { ctrl: true }));
  assert.deepEqual(onApple.ran, ["palette"]);

  const onOthers = dispatcherFor({ "Mod+k": "palette" });
  onOthers.press(keydown("k", { meta: true }));
  onOthers.press(keydown("k", { ctrl: true }));
  assert.deepEqual(onOthers.ran, ["palette"]);
});

test("letters ignore case but compare Shift exactly", () => {
  assert.equal(chordFromEvent(keydown("u")), "u");
  assert.equal(chordFromEvent(keydown("U", { shift: true })), "Shift+u");
  assert.equal(normaliseShortcut("Shift+U", elsewhere), "Shift+u");
  assert.equal(normaliseShortcut("U", elsewhere), "u");

  const { press, ran } = dispatcherFor({ u: "close", "Shift+u": "mark-unread" });
  press(keydown("u"));
  press(keydown("U", { shift: true }));
  assert.deepEqual(ran, ["close", "mark-unread"]);
});

test("other single characters such as / and # match whether or not Shift is held", () => {
  assert.equal(normaliseShortcut("Shift+/", elsewhere), "/");
  assert.equal(chordFromEvent(keydown("#", { shift: true })), "#");
  assert.equal(chordFromEvent(keydown("?", { shift: true })), "?");

  const { press, ran } = dispatcherFor({ "/": "search", "#": "trash" });
  press(keydown("/"));
  press(keydown("#", { shift: true }));
  assert.deepEqual(ran, ["search", "trash"]);
});

test("the space bar is the key named Space", () => {
  assert.equal(chordFromEvent(keydown(" ")), "Space");
  assert.equal(chordFromEvent(keydown("Shift")), null);
});

test("a sequence runs when its chords come within a second of each other", () => {
  const { press, ran, clock } = dispatcherFor({ "g i": "view:inbox" });
  press(keydown("g"));
  clock.time = 900;
  const second = press(keydown("i"));
  assert.deepEqual(ran, ["view:inbox"]);
  assert.equal(second.defaultPrevented, true);
});

test("a sequence doesn't run when its next chord comes after a second", () => {
  const { press, ran, clock } = dispatcherFor({ "g i": "view:inbox" });
  press(keydown("g"));
  clock.time = 1001;
  press(keydown("i"));
  assert.deepEqual(ran, []);
});

test("a chord that breaks a sequence can start or be a shortcut of its own", () => {
  const { press, ran, clock } = dispatcherFor({ "g i": "view:inbox", j: "next" });
  press(keydown("g"));
  clock.time = 100;
  press(keydown("j"));
  clock.time = 200;
  press(keydown("g"));
  clock.time = 300;
  press(keydown("i"));
  assert.deepEqual(ran, ["next", "view:inbox"]);
});

test("keys typed into an input, textarea, select or editable content are left alone", () => {
  const { press, ran } = dispatcherFor({ j: "next", "Mod+k": "palette" });
  for (const target of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
    const event = press(keydown("j", { target }));
    assert.equal(event.defaultPrevented, false);
  }
  assert.deepEqual(ran, []);
  assert.equal(isTypingTarget({ tagName: "BUTTON" }), false);
});

test("keys are left alone while the command bar is open", () => {
  const { press, ran } = dispatcherFor({ j: "next" }, { paletteOpen: true });
  press(keydown("j"));
  assert.deepEqual(ran, []);
});

test("chords with Ctrl, Alt or Meta run even while typing or with the command bar open", () => {
  const typing = dispatcherFor({ "Mod+k": "palette", "Alt+a": "archive" });
  typing.press(keydown("k", { ctrl: true, target: { tagName: "INPUT" } }));
  typing.press(keydown("a", { alt: true, target: { tagName: "TEXTAREA" } }));
  assert.deepEqual(typing.ran, ["palette", "archive"]);

  const paletteOpen = dispatcherFor({ "Mod+k": "palette" }, { paletteOpen: true });
  paletteOpen.press(keydown("k", { ctrl: true }));
  assert.deepEqual(paletteOpen.ran, ["palette"]);

  assert.equal(hasCommandModifier("Shift+u"), false);
  assert.equal(hasCommandModifier("Ctrl++"), true);
});

test("Enter and Space on a focused button, link or summary are left to it", () => {
  const { press, ran } = dispatcherFor({ Enter: "open", Space: "page", ArrowDown: "next", Escape: "close", e: "archive", "Ctrl+Enter": "send" });
  const link = { tagName: "A", hasAttribute: (name) => name === "href" };
  for (const target of [{ tagName: "BUTTON" }, link, { tagName: "SUMMARY" }]) {
    assert.equal(press(keydown("Enter", { target })).defaultPrevented, false);
    assert.equal(press(keydown(" ", { target })).defaultPrevented, false);
  }
  assert.deepEqual(ran, []);

  press(keydown("ArrowDown", { target: { tagName: "BUTTON" } }));
  press(keydown("Escape", { target: link }));
  press(keydown("e", { target: { tagName: "SUMMARY" } }));
  press(keydown("Enter", { ctrl: true, target: { tagName: "BUTTON" } }));
  assert.deepEqual(ran, ["next", "close", "archive", "send"]);
});

test("Enter on a link without an address, or on anything else, still runs its shortcut", () => {
  const { press, ran } = dispatcherFor({ Enter: "open" });
  const anchor = { tagName: "A", hasAttribute: () => false };
  assert.equal(activatesWithEnter(anchor), false);
  press(keydown("Enter", { target: anchor }));
  press(keydown("Enter", { target: { tagName: "DIV" } }));
  assert.deepEqual(ran, ["open", "open"]);
});

test("on Apple platforms, with Alt, a letter or digit is read from its key code, as Option types other characters", () => {
  const { press, ran } = dispatcherFor({ "Alt+k": "palette", "Alt+e": "archive", "Alt+1": "first", "Alt+Shift+k": "previous" }, { platform: apple });
  press(keydown("˚", { alt: true, code: "KeyK" }));
  press(keydown("Dead", { alt: true, code: "KeyE" }));
  press(keydown("¡", { alt: true, code: "Digit1" }));
  press(keydown("", { alt: true, shift: true, code: "KeyK" }));
  assert.deepEqual(ran, ["palette", "archive", "first", "previous"]);
  assert.equal(chordFromEvent(keydown("Dead", { code: "KeyE" }), apple), null);
  assert.equal(chordFromEvent(keydown("/", { alt: true, code: "Slash" }), apple), "Alt+/");
  assert.equal(chordFromEvent(keydown("k", { ctrl: true, alt: true, code: "KeyK" }), apple), "Ctrl+Alt+k");
});

test("elsewhere, Alt chords keep the key the layout types, and AltGr (Ctrl+Alt) keeps its character", () => {
  const { press, ran } = dispatcherFor({ "Alt+a": "archive", "Alt+q": "quit", "Mod+Alt+q": "quit-all" }, { platform: elsewhere });
  press(keydown("a", { alt: true, code: "KeyQ" }));
  press(keydown("@", { ctrl: true, alt: true, code: "KeyQ" }));
  assert.deepEqual(ran, ["archive"]);
  assert.equal(chordFromEvent(keydown("@", { ctrl: true, alt: true, code: "KeyQ" }), elsewhere), "Ctrl+Alt+@");
});

test("inside an email, unmodified scrolling keys are left to it and other keys run shortcuts", () => {
  const { pressInFrame, ran } = dispatcherFor({ ArrowDown: "next", ArrowUp: "previous", Space: "page", Escape: "close", e: "archive", "Alt+ArrowDown": "move" });
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "]) {
    assert.equal(pressInFrame(keydown(key)).defaultPrevented, false, key);
  }
  assert.deepEqual(ran, []);
  pressInFrame(keydown("Escape"));
  pressInFrame(keydown("e"));
  pressInFrame(keydown("ArrowDown", { alt: true }));
  assert.deepEqual(ran, ["close", "archive", "move"]);
});

test("a shortcut whose command doesn't apply does nothing and doesn't prevent the default", () => {
  const { press, ran } = dispatcherFor({ Enter: "open" }, { refuse: ["open"] });
  const event = press(keydown("Enter"));
  assert.deepEqual(ran, []);
  assert.equal(event.defaultPrevented, false);
});

test("a shortcut that runs prevents the default", () => {
  const { press } = dispatcherFor({ ArrowDown: "next" });
  assert.equal(press(keydown("ArrowDown")).defaultPrevented, true);
});

test("shortcuts can be looked up by the command they run", () => {
  const shortcuts = new Map([
    ["j", { commandId: "next" }],
    ["ArrowDown", { commandId: "next" }],
    ["Ctrl+k", { commandId: "palette" }],
  ]);
  const byCommand = shortcutsByCommand(shortcuts);
  assert.deepEqual(byCommand.get("next"), ["j", "ArrowDown"]);
  assert.deepEqual(byCommand.get("palette"), ["Ctrl+k"]);
  assert.equal(byCommand.get("close"), undefined);
});
