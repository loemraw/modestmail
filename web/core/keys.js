// Shortcuts: one or more chords separated by single spaces, such as "Mod+k" or "g i". A chord
// is optional modifiers joined by "+", then a key. Normalised chords put the modifiers in the
// order below, with Mod already turned into Meta or Ctrl.

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];
const MODIFIER_NAMES = { mod: "Mod", ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };
const NAMED_KEYS = [
  "Enter",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Delete",
  "Backspace",
  "Tab",
  "Space",
];
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);
// The keys that scroll an email; inside an email's frame they are left to it.
const SCROLLING_CHORDS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", "Space"]);
const SEQUENCE_TIMEOUT = 1000;

/**
 * Normalises a shortcut so that equal shortcuts compare equal.
 * Throws an Error for a shortcut it can't read.
 *
 * @param {string} shortcut  such as "Mod+k", "shift+U" or "g i"
 * @param {Object} platform
 * @param {boolean} platform.apple  Mod is Meta on Apple platforms and Ctrl elsewhere
 * @returns {string}
 */
export function normaliseShortcut(shortcut, { apple }) {
  if (typeof shortcut !== "string" || shortcut.trim() === "") {
    throw new Error("A shortcut must be a non-empty string.");
  }
  return shortcut
    .trim()
    .split(" ")
    .map((chord) => normaliseChord(chord, shortcut, apple))
    .join(" ");
}

function normaliseChord(chord, shortcut, apple) {
  if (chord === "") {
    throw new Error(`The shortcut "${shortcut}" has two spaces in a row.`);
  }
  let keyText;
  let modifierTexts;
  if (chord === "+") {
    keyText = "+";
    modifierTexts = [];
  } else if (chord.endsWith("++")) {
    keyText = "+";
    modifierTexts = chord.slice(0, -2).split("+");
  } else {
    const parts = chord.split("+");
    keyText = parts.pop();
    modifierTexts = parts;
  }

  const modifiers = new Set();
  for (const text of modifierTexts) {
    const name = MODIFIER_NAMES[text.toLowerCase()];
    if (!name) {
      throw new Error(`The shortcut "${shortcut}" has an unknown modifier "${text}".`);
    }
    modifiers.add(name === "Mod" ? (apple ? "Meta" : "Ctrl") : name);
  }
  return chordText(modifiers, readKey(keyText, shortcut));
}

function readKey(text, shortcut) {
  if (text.length === 1) {
    return text;
  }
  const named = NAMED_KEYS.find((name) => name.toLowerCase() === text.toLowerCase());
  if (!named) {
    throw new Error(`The shortcut "${shortcut}" has an unknown key "${text}".`);
  }
  return named;
}

function isLetter(key) {
  return key.length === 1 && key.toLowerCase() !== key.toUpperCase();
}

// Letters are lower case and keep Shift; other single characters drop it, since typing them
// may need Shift on one keyboard and not on another.
function chordText(modifiers, key) {
  if (key.length === 1 && !isLetter(key)) {
    modifiers.delete("Shift");
  }
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  return [...ordered, isLetter(key) ? key.toLowerCase() : key].join("+");
}

// On Apple platforms Option (Alt) types another character or starts a dead key (Option+k is
// "˚"), so with Alt a letter or digit key is read from its place on the keyboard instead.
// Elsewhere Ctrl+Alt is AltGr, which types characters of its own, so it keeps event.key.
function keyOf(event, apple) {
  const place = apple && event.altKey && !event.ctrlKey ? /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code ?? "") : null;
  if (place) {
    return (place[1] ?? place[2]).toLowerCase();
  }
  return event.key === " " ? "Space" : event.key;
}

/**
 * The normalised chord a keydown event types, or null for a key that is only a modifier.
 * On Apple platforms, with Alt and without Ctrl, a letter or digit comes from `event.code`:
 * its position on a US layout.
 *
 * @param {{key: string, code?: string, ctrlKey: boolean, altKey: boolean, shiftKey: boolean, metaKey: boolean}} event
 * @param {{apple: boolean}} [platform]
 * @returns {string|null}
 */
export function chordFromEvent(event, { apple = false } = {}) {
  const key = keyOf(event, apple);
  if (MODIFIER_KEYS.has(key) || key === "Dead" || key === "Unidentified") {
    return null;
  }
  const modifiers = new Set();
  if (event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  if (event.metaKey) modifiers.add("Meta");
  return chordText(modifiers, key);
}

/**
 * Whether a normalised chord holds Ctrl, Alt or Meta (Mod is one of these once normalised).
 *
 * @param {string} chord
 * @returns {boolean}
 */
export function hasCommandModifier(chord) {
  const parts = chord.endsWith("++") ? chord.slice(0, -2).split("+") : chord.split("+").slice(0, -1);
  return parts.some((part) => part === "Ctrl" || part === "Alt" || part === "Meta");
}

/**
 * Whether keys typed into this element are text: an input, textarea, select or editable content.
 *
 * @param {any} element
 * @returns {boolean}
 */
export function isTypingTarget(element) {
  if (!element) {
    return false;
  }
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true;
}

/**
 * Whether this element acts on Enter and Space itself: a button, a link or a summary.
 *
 * @param {any} element
 * @returns {boolean}
 */
export function activatesWithEnter(element) {
  if (!element) {
    return false;
  }
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  return tag === "BUTTON" || tag === "SUMMARY" || (tag === "A" && element.hasAttribute?.("href") === true);
}

/**
 * Groups shortcuts by the command they run.
 *
 * @param {Map<string, {commandId: string}>} shortcuts  normalised shortcut → its registration
 * @returns {Map<string, string[]>}  command id → its shortcuts
 */
export function shortcutsByCommand(shortcuts) {
  const byCommand = new Map();
  for (const [keys, { commandId }] of shortcuts) {
    if (!byCommand.has(commandId)) {
      byCommand.set(commandId, []);
    }
    byCommand.get(commandId).push(keys);
  }
  return byCommand;
}

/**
 * Creates the keydown handler that runs shortcuts.
 *
 * @param {Object} dependencies
 * @param {() => Map<string, {commandId: string}>} dependencies.shortcuts  the current registrations
 * @param {(commandId: string) => boolean} dependencies.runCommand
 *   runs the command if its `when` passes, and says whether it ran
 * @param {() => boolean} dependencies.isPaletteOpen
 * @param {() => number} dependencies.now  milliseconds
 * @param {boolean} [dependencies.apple]  whether this is an Apple platform
 * @returns {{handleKeydown: (event: KeyboardEvent) => void, handleFrameKeydown: (event: KeyboardEvent) => void}}
 *   handleFrameKeydown leaves unmodified scrolling keys (arrows, Page Up and Down, Home, End,
 *   Space) to the email frame they were pressed in
 */
export function createKeyDispatcher({ shortcuts, runCommand, isPaletteOpen, now, apple = false }) {
  let pending = [];
  let lastChordAt = -Infinity;

  function handleKeydown(event) {
    if (event.isComposing) {
      return;
    }
    const chord = chordFromEvent(event, { apple });
    if (chord === null) {
      return;
    }
    if ((isTypingTarget(event.target) || isPaletteOpen()) && !hasCommandModifier(chord)) {
      pending = [];
      return;
    }
    if ((chord === "Enter" || chord === "Space") && activatesWithEnter(event.target)) {
      pending = [];
      return;
    }

    const time = now();
    if (time - lastChordAt > SEQUENCE_TIMEOUT) {
      pending = [];
    }
    lastChordAt = time;

    const registered = shortcuts();
    // A chord that doesn't continue the pending sequence may start a new one.
    for (const sequence of pending.length > 0 ? [[...pending, chord], [chord]] : [[chord]]) {
      const keys = sequence.join(" ");
      const match = registered.get(keys);
      if (match) {
        pending = [];
        if (runCommand(match.commandId)) {
          event.preventDefault();
        }
        return;
      }
      if ([...registered.keys()].some((candidate) => candidate.startsWith(`${keys} `))) {
        pending = sequence;
        return;
      }
    }
    pending = [];
  }

  // The same, for a keydown inside an email's frame, whose scrolling keys stay with the frame.
  function handleFrameKeydown(event) {
    if (!SCROLLING_CHORDS.has(chordFromEvent(event, { apple }))) {
      handleKeydown(event);
    }
  }

  return { handleKeydown, handleFrameKeydown };
}
