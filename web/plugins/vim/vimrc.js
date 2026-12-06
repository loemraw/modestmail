// The vim plugin's vimrc: normal-mode maps, the leader and timeoutlen, from vimrc-style lines.

const DEFAULT_LEADER = "\\";
const DEFAULT_TIMEOUTLEN = 1000;

const KEY_NAMES = ["CR", "Esc", "Tab", "BS", "Del", "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown"];
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

// The named keys, by their notation name in lower case, as the token each stands for.
const NAMED_KEYS = new Map([
  ...[...KEY_NAMES, ...FUNCTION_KEYS].map((name) => [name.toLowerCase(), `<${name}>`]),
  ["enter", "<CR>"],
  ["return", "<CR>"],
]);

const OTHER_NAMES = new Map([
  ["lt", "<"],
  ["space", "<Space>"],
  ["bar", "|"],
  ["bslash", "\\"],
]);

const MAP_COMMANDS = new Map([
  ["map", { noremap: false }],
  ["nmap", { noremap: false }],
  ["noremap", { noremap: true }],
  ["nnoremap", { noremap: true }],
]);
const UNMAP_COMMANDS = new Set(["unmap", "nunmap"]);
const MAPCLEAR_COMMANDS = new Set(["mapclear", "nmapclear"]);
const MAP_ARGUMENT = /^<(silent|buffer|nowait|expr|unique|script|special)>/i;
const NOP = /^<nop>$/i;
const COMMAND_RHS = /^:(\S+)<cr>$/i;
const PRINTABLE = /^\P{Cc}$/u;

/**
 * @typedef {{keys: string[]} | {command: string} | {nop: true}} MapRhs
 * @typedef {{lhs: string[], rhs: MapRhs, noremap: boolean}} VimMap
 */

/**
 * The lines of the plugin's vimrc option: none when it isn't given, a string split at each line
 * break (`\n`, or `\r\n`), or a list of strings, each one line.
 *
 * @param {unknown} option
 * @returns {string[]}
 */
export function vimrcLines(option) {
  if (option === undefined) {
    return [];
  }
  if (typeof option === "string") {
    return option.split(/\r?\n/);
  }
  if (Array.isArray(option) && option.every((line) => typeof line === "string")) {
    return [...option];
  }
  throw new Error("the vimrc option must be a string or a list of strings");
}

/**
 * Reads a vimrc's lines: map, noremap, nmap, nnoremap, unmap, nunmap, mapclear and nmapclear,
 * `let mapleader`, and `set timeoutlen` (or `tm`). Every map is a normal-mode map, and no two
 * have the same lhs. Throws an Error saying "vimrc line N: " and why, for the first line it
 * can't use.
 *
 * @param {string[]} lines
 * @returns {{maps: VimMap[], timeoutlen: number}}
 */
export function parseVimrc(lines) {
  const state = { maps: [], timeoutlen: DEFAULT_TIMEOUTLEN, leader: DEFAULT_LEADER };
  for (const [index, line] of lines.entries()) {
    try {
      readLine(line, state);
    } catch (error) {
      if (error instanceof VimrcProblem) {
        throw new Error(`vimrc line ${index + 1}: ${error.message}`);
      }
      throw error;
    }
  }
  return { maps: state.maps, timeoutlen: state.timeoutlen };
}

/**
 * The keys a piece of vim key notation stands for, as tokens such as `j`, `<CR>` and `<C-d>`.
 * `<Leader>` stands for leader, and a space for `<Space>`. A `<` that doesn't start a known name
 * stands for itself.
 *
 * @param {string} text
 * @param {string} leader
 * @returns {string[]}
 */
export function parseKeys(text, leader) {
  const characters = [...text];
  const keys = [];
  let index = 0;
  while (index < characters.length) {
    const character = characters[index];
    if (character === "<") {
      const close = characters.indexOf(">", index + 1);
      const token = close === -1 ? null : namedToken(characters.slice(index + 1, close).join(""), leader);
      if (token !== null) {
        keys.push(token);
        index = close + 1;
        continue;
      }
    }
    keys.push(character === " " ? "<Space>" : character);
    index += 1;
  }
  return keys;
}

class VimrcProblem extends Error {}

function namedToken(name, leader) {
  const lower = name.toLowerCase();
  if (NAMED_KEYS.has(lower)) {
    return NAMED_KEYS.get(lower);
  }
  if (OTHER_NAMES.has(lower)) {
    return OTHER_NAMES.get(lower);
  }
  if (lower === "leader") {
    return leader;
  }
  if (lower.startsWith("c-")) {
    const character = name.slice(2);
    return PRINTABLE.test(character) ? `<C-${character.toLowerCase()}>` : null;
  }
  if (lower === "s-space") {
    return "<S-Space>";
  }
  if (lower.startsWith("s-") && NAMED_KEYS.has(lower.slice(2))) {
    return `<S-${NAMED_KEYS.get(lower.slice(2)).slice(1)}`;
  }
  return null;
}

function readLine(line, state) {
  const text = line.replace(/^[\s:]*/, "");
  if (text === "" || text.startsWith('"')) {
    return;
  }
  const [, command, rest] = /^(\S+)\s*(.*)$/s.exec(text);
  if (MAP_COMMANDS.has(command)) {
    addMap(command, rest, MAP_COMMANDS.get(command).noremap, state);
  } else if (UNMAP_COMMANDS.has(command)) {
    removeMap(command, rest, state);
  } else if (MAPCLEAR_COMMANDS.has(command)) {
    if (rest.trim() !== "") {
      throw new VimrcProblem(`${command} takes no arguments`);
    }
    state.maps = [];
  } else if (command === "let") {
    state.leader = readLeader(rest, state.leader);
  } else if (command === "set") {
    state.timeoutlen = readTimeoutlen(rest.trim());
  } else {
    throw new VimrcProblem(`${command} isn't supported`);
  }
}

function addMap(command, text, noremap, state) {
  let rest = text.trimStart();
  for (let argument = MAP_ARGUMENT.exec(rest); argument !== null; argument = MAP_ARGUMENT.exec(rest)) {
    if (argument[1].toLowerCase() !== "silent") {
      throw new VimrcProblem(`${argument[0]} isn't supported`);
    }
    rest = rest.slice(argument[0].length).trimStart();
  }
  const [, lhsText = "", rhsText = ""] = /^(\S*)(.*)$/s.exec(rest);
  const lhs = NOP.test(lhsText) ? [] : parseKeys(lhsText, state.leader);
  if (lhs.length === 0) {
    throw new VimrcProblem(`${command} needs keys to map`);
  }
  const rhs = readRhs(rhsText.trim(), state.leader);
  if (rhs === null) {
    throw new VimrcProblem(`${command} needs a right-hand side`);
  }
  const map = { lhs, rhs, noremap };
  const index = state.maps.findIndex((existing) => sameKeys(existing.lhs, lhs));
  if (index === -1) {
    state.maps.push(map);
  } else {
    state.maps[index] = map;
  }
}

function readRhs(text, leader) {
  if (text === "") {
    return null;
  }
  if (NOP.test(text)) {
    return { nop: true };
  }
  const command = COMMAND_RHS.exec(text);
  if (command !== null) {
    return { command: command[1] };
  }
  return { keys: parseKeys(text, leader) };
}

function removeMap(command, text, state) {
  const lhsText = text.trim();
  if (lhsText === "") {
    throw new VimrcProblem(`${command} needs keys to unmap`);
  }
  const lhs = parseKeys(lhsText, state.leader);
  const index = state.maps.findIndex((existing) => sameKeys(existing.lhs, lhs));
  if (index === -1) {
    throw new VimrcProblem(`no mapping for ${lhsText}`);
  }
  state.maps.splice(index, 1);
}

function readLeader(text, leader) {
  const name = /^[^\s=]+/.exec(text)?.[0];
  if (name !== undefined && name !== "mapleader" && name !== "g:mapleader") {
    throw new VimrcProblem(`let ${name} isn't supported`);
  }
  const value = name === undefined ? null : /^\s*=\s*(.*?)\s*$/s.exec(text.slice(name.length));
  const keys = value === null ? null : readString(value[1], leader);
  if (keys === null) {
    throw new VimrcProblem('let needs a quoted string, such as let mapleader = ","');
  }
  if (keys.length !== 1) {
    throw new VimrcProblem("mapleader must be one key");
  }
  return keys[0];
}

// The keys a vim string stands for, or null when text is not one string.
function readString(text, leader) {
  const single = /^'((?:[^']|'')*)'$/s.exec(text);
  if (single !== null) {
    return [...single[1].replaceAll("''", "'")].map(characterKey);
  }
  if (!text.startsWith('"')) {
    return null;
  }
  const keys = [];
  let index = 1;
  while (index < text.length) {
    const character = text[index];
    if (character === '"') {
      return index === text.length - 1 ? keys : null;
    }
    if (character !== "\\") {
      const codePoint = String.fromCodePoint(text.codePointAt(index));
      keys.push(characterKey(codePoint));
      index += codePoint.length;
      continue;
    }
    const escaped = text[index + 1];
    if (escaped === "\\" || escaped === '"') {
      keys.push(escaped);
      index += 2;
      continue;
    }
    const close = escaped === "<" ? text.indexOf(">", index + 2) : -1;
    const token = close === -1 ? null : namedToken(text.slice(index + 2, close), leader);
    if (token === null) {
      return null;
    }
    keys.push(token);
    index = close + 1;
  }
  return null;
}

function characterKey(character) {
  return character === " " ? "<Space>" : character;
}

function readTimeoutlen(text) {
  const option = /^(timeoutlen|tm)(?!\w)(.*)$/s.exec(text);
  if (option === null) {
    const written = text === "" ? "set" : `set ${text}`;
    throw new VimrcProblem(`${written} isn't supported`);
  }
  const value = /^=(\d+)$/.exec(option[2]);
  if (value === null) {
    throw new VimrcProblem("timeoutlen must be a whole number of milliseconds");
  }
  return Number(value[1]);
}

function sameKeys(first, second) {
  return first.length === second.length && first.every((key, index) => key === second[index]);
}
