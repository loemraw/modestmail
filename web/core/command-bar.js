// The command bar: a dialog that lists the commands that can run now and runs the one picked.

import { h } from "./dom.js";

const LIST_ID = "mm-command-list";

/**
 * Creates the page's command bar. Its dialog is added at the end of the body the first time it
 * opens. Opening it lists the commands available at that moment; typing keeps those whose title
 * matches. Enter or a click closes the bar, then runs the command by its id. Keys whose keydown
 * is already default-prevented are left alone.
 *
 * @param {Object} options
 * @param {import("./commands.js").Commands} options.commands
 * @param {(text: string) => void} options.reportProblem  told when a command throws or rejects
 * @returns {{open: () => void, close: () => void, toggle: () => void}}
 */
export function createCommandBar({ commands, reportProblem }) {
  let bar = null;
  let offered = [];
  let matching = [];
  let active = 0;
  let focusBefore = null;
  let pressedOutside = false;

  function build() {
    const input = h("input", {
      class: "mm-command-input",
      type: "text",
      role: "combobox",
      "aria-expanded": "true",
      "aria-controls": LIST_ID,
      "aria-autocomplete": "list",
      placeholder: "Type a command",
      autocomplete: "off",
      "aria-label": "Command",
      onInput: showMatches,
      onKeydown: followKey,
    });
    const list = h("ul", {
      class: "mm-command-list",
      id: LIST_ID,
      role: "listbox",
      "aria-label": "Commands",
      // A list long enough to scroll could otherwise take focus on Tab.
      tabindex: "-1",
      onPointermove: activateUnderPointer,
      onClick: runClicked,
    });
    const none = h("p", { class: "mm-command-none" }, "No commands match.");
    const dialog = h(
      "dialog",
      {
        class: "mm-command-bar",
        "aria-label": "Commands",
        onClose: giveFocusBack,
        onMousedown: keepPressFromInput,
        onPointerdown: notePress,
        onClick: closeOnClickOutside,
        onFocusin: keepFocusInInput,
      },
      input,
      list,
    );
    document.body.append(dialog);
    return { dialog, input, list, none };
  }

  // The keys work from the input, so a press elsewhere in the bar leaves focus there. A press on
  // the list itself is on its scrollbar or padding, and goes ahead so the scrollbar can be dragged.
  function keepPressFromInput(event) {
    if (event.target !== bar.input && event.target !== bar.list) {
      event.preventDefault();
    }
  }

  // A click on the backdrop targets the dialog, as one on its padding does, so the point tells
  // them apart.
  function isOutsideBar(event) {
    const box = bar.dialog.getBoundingClientRect();
    return (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    );
  }

  function notePress(event) {
    pressedOutside = isOutsideBar(event);
  }

  function closeOnClickOutside(event) {
    if (event.target === bar.dialog && pressedOutside && isOutsideBar(event)) {
      close();
    }
  }

  function keepFocusInInput(event) {
    if (event.target !== bar.input) {
      bar.input.focus();
    }
  }

  function itemId(index) {
    return `mm-command-${index}`;
  }

  function showMatches() {
    matching = commands.match(offered, bar.input.value);
    active = 0;
    bar.list.replaceChildren(
      ...matching.map((command, index) =>
        h(
          "li",
          {
            class: index === active ? "mm-command is-active" : "mm-command",
            id: itemId(index),
            role: "option",
            "aria-selected": String(index === active),
          },
          command.title,
        ),
      ),
    );
    bar.list.scrollTop = 0;
    if (matching.length === 0) {
      bar.input.removeAttribute("aria-activedescendant");
      bar.list.after(bar.none);
    } else {
      bar.input.setAttribute("aria-activedescendant", itemId(active));
      bar.none.remove();
    }
  }

  function setActive(index) {
    const items = bar.list.children;
    items[active].classList.remove("is-active");
    items[active].setAttribute("aria-selected", "false");
    active = index;
    items[active].classList.add("is-active");
    items[active].setAttribute("aria-selected", "true");
    bar.input.setAttribute("aria-activedescendant", itemId(active));
  }

  function followKey(event) {
    if (event.isComposing || event.defaultPrevented) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matching.length > 0) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((active + step + matching.length) % matching.length);
        bar.list.children[active].scrollIntoView({ block: "nearest" });
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (matching.length > 0) {
        runCommand(matching[active]);
      }
    }
  }

  function indexOfItem(target) {
    const item = target instanceof Element ? target.closest(".mm-command") : null;
    return item === null ? -1 : [...bar.list.children].indexOf(item);
  }

  function activateUnderPointer(event) {
    const index = indexOfItem(event.target);
    if (index !== -1 && index !== active) {
      setActive(index);
    }
  }

  function runClicked(event) {
    const index = indexOfItem(event.target);
    if (index !== -1) {
      runCommand(matching[index]);
    }
  }

  function runCommand(command) {
    close();
    commands.run(command.id, reportProblem);
  }

  function giveFocusBack() {
    const element = focusBefore;
    focusBefore = null;
    if (element?.isConnected) {
      element.focus();
    }
  }

  function open() {
    bar ??= build();
    bar.input.value = "";
    offered = commands.available();
    showMatches();
    if (!bar.dialog.open) {
      focusBefore = document.activeElement;
      bar.dialog.showModal();
    }
    bar.input.focus();
  }

  function close() {
    if (bar?.dialog.open) {
      bar.dialog.close();
      // At once, rather than on the close event, so a command run next can move focus elsewhere.
      giveFocusBack();
    }
  }

  function toggle() {
    if (bar?.dialog.open) {
      close();
    } else {
      open();
    }
  }

  return { open, close, toggle };
}
