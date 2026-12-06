// Vim keys for moving around the list and the open thread, with maps from a vimrc option.

import { createDispatcher, keyFromEvent } from "./keys.js";
import { parseVimrc, vimrcLines } from "./vimrc.js";

const LINE_STEP_PX = 40;
const TYPING_TARGETS = 'input, textarea, select, [contenteditable]:not([contenteditable="false" i])';

/**
 * Sets the vim plugin up: reads its vimrc, adds the Next thread and Previous thread commands, and
 * listens for keys. Throws when the vimrc option or one of its lines can't be used.
 *
 * @param {Object} modestmail  the plugin API
 * @param {{vimrc?: string | string[]}} options
 */
export default function setUp(modestmail, options) {
  const { maps, timeoutlen } = parseVimrc(vimrcLines(options.vimrc));
  const { runCommand } = modestmail;

  modestmail.addCommand({
    id: "vim.next-thread",
    title: "Next thread",
    isAvailable: () => isReading() && neighbourIndex(1) !== null,
    run: () => openNeighbour(1),
  });
  modestmail.addCommand({
    id: "vim.previous-thread",
    title: "Previous thread",
    isAvailable: () => isReading() && neighbourIndex(-1) !== null,
    run: () => openNeighbour(-1),
  });

  const times = (count) => count ?? 1;
  const nothing = () => {};
  const listOrReaderKey = (keys, inList, inReader) => ({ keys, run: (count) => (isReading() ? inReader(count) : inList(count)) });
  const commandKey = (keys, id) => ({ keys, run: () => runCommand(id) });
  const builtins = [
    listOrReaderKey(["j"], (count) => moveCursorBy(times(count)), (count) => scrollReaderBy(times(count) * LINE_STEP_PX)),
    listOrReaderKey(["k"], (count) => moveCursorBy(-times(count)), (count) => scrollReaderBy(-times(count) * LINE_STEP_PX)),
    listOrReaderKey(["<C-d>"], (count) => moveCursorBy(times(count) * halfPageOfRows()), (count) => scrollReaderBy(times(count) * halfReader())),
    listOrReaderKey(["<C-u>"], (count) => moveCursorBy(-times(count) * halfPageOfRows()), (count) => scrollReaderBy(-times(count) * halfReader())),
    listOrReaderKey(["g", "g"], (count) => moveCursorTo(count ?? 1), () => scrollReaderTo(0)),
    listOrReaderKey(["G"], (count) => moveCursorTo(count ?? rows().length), () => scrollReaderTo(reader().scrollHeight)),
    listOrReaderKey(["o"], openCursorRow, nothing),
    listOrReaderKey(["}"], nothing, (count) => scrollToEmail(1, times(count))),
    listOrReaderKey(["{"], nothing, (count) => scrollToEmail(-1, times(count))),
    listOrReaderKey(["J"], nothing, (count) => openNeighbour(times(count))),
    listOrReaderKey(["K"], nothing, (count) => openNeighbour(-times(count))),
    listOrReaderKey(["u"], nothing, backToList),
    commandKey(["c"], "new-message"),
    commandKey(["r"], "reply"),
    commandKey(["a"], "reply-all"),
    commandKey(["f"], "forward"),
    commandKey(["U"], "mark-unread"),
    { keys: [":"], run: () => document.querySelector(".mm-commands")?.click() },
  ];

  const dispatcher = createDispatcher({
    maps,
    timeoutlen,
    builtins,
    runCommand,
    // Something other than a key can open a dialog or move focus into a field while keys wait for a map.
    setTimer: (callback, ms) => setTimeout(() => (pageTakesKeys() ? dispatcher.reset() : callback()), ms),
    clearTimer: (handle) => clearTimeout(handle),
  });

  document.addEventListener(
    "keydown",
    (event) => {
      if (isLeftToThePage(event)) {
        dispatcher.reset();
        return;
      }
      const key = keyFromEvent(event);
      const pageTookKeys = pageTakesKeys();
      const taken = key !== null && dispatcher.press(key);
      // A dialog or field that the keys opened or focused would otherwise take this key as typed.
      if (taken || (!pageTookKeys && pageTakesKeys())) {
        event.preventDefault();
      }
    },
    { capture: true },
  );
  document.addEventListener("pointerdown", () => dispatcher.reset(), { capture: true });
  // A click in an email happens in the email's own document; here it shows only as focus leaving
  // the page's window for the email's frame.
  window.addEventListener("blur", () => dispatcher.reset());
  document.addEventListener(
    "focusin",
    (event) => {
      if (isTypingTarget(event.target) || isInDialog(event.target) || event.target instanceof HTMLIFrameElement) {
        dispatcher.reset();
      }
    },
    { capture: true },
  );

  function backToList() {
    const selected = selectedItem();
    const focusSelectedRow = () => selected.querySelector(".mm-row").focus();
    if (selected !== null) {
      // A narrow screen hides the list until the thread has closed, and a hidden link can't take focus.
      window.addEventListener("hashchange", focusSelectedRow, { once: true });
    }
    if (!runCommand("go-to-inbox")) {
      window.removeEventListener("hashchange", focusSelectedRow);
    }
  }
}

function isLeftToThePage(event) {
  return event.defaultPrevented || event.isComposing || isDialogOpen() || isTypingTarget(event.target);
}

function pageTakesKeys() {
  return isDialogOpen() || isTypingTarget(document.activeElement);
}

function isDialogOpen() {
  return document.querySelector("dialog[open]") !== null;
}

function isTypingTarget(target) {
  return target instanceof Element && target.closest(TYPING_TARGETS) !== null;
}

function isInDialog(target) {
  return target instanceof Element && target.closest("dialog[open]") !== null;
}

function isReading() {
  return document.querySelector(".mm-app")?.classList.contains("is-reading") ?? false;
}

function reader() {
  return document.querySelector(".mm-reader");
}

function rows() {
  return [...document.querySelectorAll(".mm-list .mm-row")];
}

function items() {
  return [...document.querySelectorAll(".mm-list .mm-item")];
}

function selectedItem() {
  return document.querySelector(".mm-list .mm-item.is-selected");
}

function clamp(value, lowest, highest) {
  return Math.min(Math.max(value, lowest), highest);
}

function focusRow(row) {
  // focus() on its own would scroll a row out of view to the middle of the list.
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}

function cursorIndex(all) {
  return all.indexOf(document.activeElement);
}

function moveCursorBy(step) {
  const all = rows();
  if (all.length === 0) {
    return;
  }
  const current = cursorIndex(all);
  focusRow(all[current === -1 ? 0 : clamp(current + step, 0, all.length - 1)]);
}

function moveCursorTo(position) {
  const all = rows();
  if (all.length > 0) {
    focusRow(all[clamp(position - 1, 0, all.length - 1)]);
  }
}

function halfPageOfRows() {
  const pane = document.querySelector(".mm-list-pane");
  const firstRow = rows()[0];
  if (pane === null || firstRow === undefined) {
    return 1;
  }
  return Math.max(1, Math.floor(pane.clientHeight / 2 / firstRow.offsetHeight));
}

function openCursorRow() {
  const all = rows();
  all[cursorIndex(all)]?.click();
}

function scrollReaderBy(top) {
  reader()?.scrollBy({ top, behavior: "instant" });
}

function scrollReaderTo(top) {
  reader()?.scrollTo({ top, behavior: "instant" });
}

function halfReader() {
  return (reader()?.clientHeight ?? 0) / 2;
}

// Scrolls the next (direction 1) or previous (-1) email to the reader's top, count times over.
function scrollToEmail(direction, count) {
  const pane = reader();
  if (pane === null) {
    return;
  }
  for (let step = 0; step < count; step += 1) {
    const paneTop = pane.getBoundingClientRect().top + pane.clientTop;
    const offsets = [...pane.querySelectorAll(".mm-email")].map((email) => email.getBoundingClientRect().top - paneTop);
    const offset = direction > 0 ? offsets.find((top) => top > 1) : offsets.findLast((top) => top < -1);
    if (offset === undefined) {
      return;
    }
    pane.scrollBy({ top: offset, behavior: "instant" });
  }
}

function neighbourIndex(step) {
  const all = items();
  const selected = all.indexOf(selectedItem());
  if (selected === -1) {
    return null;
  }
  const target = clamp(selected + step, 0, all.length - 1);
  return target === selected ? null : target;
}

function openNeighbour(step) {
  const target = neighbourIndex(step);
  if (target !== null) {
    const row = items()[target].querySelector(".mm-row");
    focusRow(row);
    row.click();
  }
}
