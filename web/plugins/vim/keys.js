// The vim plugin's keys: a key event as a vim key token, and the dispatcher that turns tokens into
// maps' expansions and the plugin's own keys, as vim does with typeahead.

const NAMED_KEYS = new Map([
  ["Enter", "CR"],
  ["Escape", "Esc"],
  ["Tab", "Tab"],
  ["Backspace", "BS"],
  ["Delete", "Del"],
  ["ArrowUp", "Up"],
  ["ArrowDown", "Down"],
  ["ArrowLeft", "Left"],
  ["ArrowRight", "Right"],
  ["Home", "Home"],
  ["End", "End"],
  ["PageUp", "PageUp"],
  ["PageDown", "PageDown"],
  ...Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, `F${index + 1}`]),
]);

const SYMBOL = /^[^\p{L}\p{N}\s]$/u;

const MAX_EXPANSIONS = 100;
const MAX_COUNT = 9999;

/**
 * The vim key token for a key event, such as `j`, `J`, `<Space>`, `<S-Space>`, `<CR>`, `<S-Tab>`
 * or `<C-d>`. A symbol typed with Alt, as `{` is on keyboards that need Option or AltGr for it, is
 * that symbol. Null for a key the plugin never reads: any key with Meta, Alt with anything but a
 * symbol, Ctrl with anything but one character, Ctrl and Shift together, and keys that aren't
 * characters or named keys, such as Shift on its own.
 *
 * @param {{key: string, ctrlKey: boolean, altKey: boolean, metaKey: boolean, shiftKey: boolean}} event
 * @returns {string | null}
 */
export function keyFromEvent({ key, ctrlKey, altKey, metaKey, shiftKey }) {
  if (metaKey) {
    return null;
  }
  const isCharacter = [...key].length === 1;
  if (altKey) {
    return isCharacter && SYMBOL.test(key) ? characterToken(key, false) : null;
  }
  if (ctrlKey) {
    return isCharacter && !shiftKey ? `<C-${key.toLowerCase()}>` : null;
  }
  if (isCharacter) {
    return characterToken(key, shiftKey);
  }
  const name = NAMED_KEYS.get(key);
  if (name === undefined) {
    return null;
  }
  return shiftKey ? `<S-${name}>` : `<${name}>`;
}

function characterToken(character, shiftKey) {
  if (character === " ") {
    return shiftKey ? "<S-Space>" : "<Space>";
  }
  return character;
}

/**
 * @typedef {Object} Builtin
 * @property {string[]} keys  the keys that run it, such as ["g", "g"]
 * @property {(count: number | null) => void} run  given the count typed before the keys, if any
 */

/**
 * @typedef {Object} Dispatcher
 * @property {(key: string) => boolean} press  Takes the next key typed; true when the dispatcher
 *   used it, so the page should do nothing more with it.
 * @property {() => void} reset  Forgets any keys and count typed so far.
 */

/**
 * Creates the dispatcher for the vim plugin's keys. Keys first go through the maps, which wait
 * up to timeoutlen milliseconds for the rest of a longer lhs, then to the builtins, which take a
 * count and wait as long as it takes for the rest of their keys. `<Esc>` drops whatever is
 * waiting.
 *
 * @param {Object} options
 * @param {import("./vimrc.js").VimMap[]} options.maps
 * @param {number} options.timeoutlen
 * @param {Builtin[]} options.builtins
 * @param {(id: string) => void} options.runCommand  runs a map's `:id<CR>`
 * @param {(callback: () => void, ms: number) => unknown} options.setTimer
 * @param {(handle: unknown) => void} options.clearTimer
 * @returns {Dispatcher}
 */
export function createDispatcher({ maps, timeoutlen, builtins, runCommand, setTimer, clearTimer }) {
  let pending = [];
  let timer = null;
  let count = null;
  let queued = [];
  let expansions = 0;
  let expansionDropped = false;

  function press(key) {
    if (key === "<Esc>" && (pending.length > 0 || queued.length > 0 || count !== null)) {
      reset();
      return true;
    }
    startTurn();
    return feedMapped(key);
  }

  function reset() {
    cancelTimer();
    pending = [];
    clearBuiltinKeys();
  }

  function startTurn() {
    expansions = 0;
    expansionDropped = false;
  }

  function cancelTimer() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function clearBuiltinKeys() {
    count = null;
    queued = [];
  }

  function feedMapped(key) {
    cancelTimer();
    pending.push(key);
    if (maps.some((map) => map.lhs.length > pending.length && startsWith(map.lhs, pending))) {
      timer = setTimer(timeOut, timeoutlen);
      return true;
    }
    const map = maps.find((candidate) => sameKeys(candidate.lhs, pending));
    if (map !== undefined) {
      pending = [];
      expand(map);
      return true;
    }
    if (pending.length === 1) {
      pending = [];
      return feedBuiltin(key);
    }
    return resolvePending();
  }

  // Expands the longest map the pending keys start with, or else gives the first key to the
  // builtins, then reads the keys after it again, as if typed.
  function resolvePending() {
    const keys = pending;
    pending = [];
    const map = longestMapStarting(keys);
    let rest;
    let taken = true;
    if (map === undefined) {
      taken = feedBuiltin(keys[0]);
      rest = keys.slice(1);
    } else {
      expand(map);
      rest = keys.slice(map.lhs.length);
    }
    for (const key of rest) {
      taken = feedMapped(key);
    }
    return taken;
  }

  function longestMapStarting(keys) {
    for (let length = keys.length; length >= 1; length -= 1) {
      const map = maps.find((candidate) => sameKeys(candidate.lhs, keys.slice(0, length)));
      if (map !== undefined) {
        return map;
      }
    }
    return undefined;
  }

  function timeOut() {
    timer = null;
    startTurn();
    resolvePending();
  }

  function expand({ lhs, rhs, noremap }) {
    expansions += 1;
    if (expansions > MAX_EXPANSIONS) {
      expansionDropped = true;
    }
    if (expansionDropped) {
      return;
    }
    if (rhs.nop) {
      clearBuiltinKeys();
    } else if (rhs.command !== undefined) {
      clearBuiltinKeys();
      runCommand(rhs.command);
    } else if (noremap) {
      rhs.keys.forEach(feedBuiltin);
    } else {
      const unmapped = startsWith(rhs.keys, lhs) ? lhs.length : 0;
      rhs.keys.slice(0, unmapped).forEach(feedBuiltin);
      for (const key of rhs.keys.slice(unmapped)) {
        if (expansionDropped) {
          return;
        }
        feedMapped(key);
      }
    }
  }

  function feedBuiltin(key) {
    if (queued.length === 0 && (/^[1-9]$/.test(key) || (key === "0" && count !== null))) {
      count = Math.min(MAX_COUNT, (count ?? 0) * 10 + Number(key));
      return true;
    }
    const hadKeys = count !== null || queued.length > 0;
    queued.push(key);
    const builtin = builtins.find((candidate) => sameKeys(candidate.keys, queued));
    if (builtin !== undefined) {
      const given = count;
      clearBuiltinKeys();
      builtin.run(given);
      return true;
    }
    if (builtins.some((candidate) => candidate.keys.length > queued.length && startsWith(candidate.keys, queued))) {
      return true;
    }
    clearBuiltinKeys();
    return hadKeys ? feedBuiltin(key) : false;
  }

  return { press, reset };
}

function startsWith(keys, prefix) {
  return prefix.length <= keys.length && prefix.every((key, index) => key === keys[index]);
}

function sameKeys(first, second) {
  return first.length === second.length && startsWith(first, second);
}
