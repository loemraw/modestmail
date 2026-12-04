// The command bar: a modal dialog that lists commands, offers a choice, or asks for text.

import { h } from "./dom.js";

/**
 * Whether every whitespace-separated word of `query` appears in `title`, ignoring case.
 *
 * @param {string} title
 * @param {string} query
 * @returns {boolean}
 */
export function matchesQuery(title, query) {
  const lowerTitle = title.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => lowerTitle.includes(word));
}

/**
 * Creates the command bar and adds its dialog to `container`.
 *
 * @param {Object} dependencies
 * @param {HTMLElement} dependencies.container
 * @param {{availableCommands: Function, runCommand: Function}} dependencies.host
 */
export function createPalette({ container, host }) {
  const label = h("label", { for: "mm-palette-input" });
  const hint = h("p", { class: "mm-palette-hint", id: "mm-palette-hint" });
  const input = h("input", {
    class: "mm-palette-input",
    id: "mm-palette-input",
    type: "text",
    autocomplete: "off",
    spellcheck: "false",
  });
  const list = h("ul", { class: "mm-palette-list", id: "mm-palette-list", role: "listbox", "aria-label": "Commands" });
  const dialog = h("dialog", { class: "mm-palette" }, label, input, list);
  container.append(dialog);

  // The open interaction: its mode, its items, and how it ends.
  let current = null;
  let shown = [];
  let activeIndex = 0;

  function finish(value) {
    if (!current) {
      return;
    }
    const { resolve } = current;
    current = null;
    resolve(value);
  }

  function open(interaction, { title, hintText, value, labelHidden }) {
    finish(null);
    current = interaction;
    label.textContent = title;
    label.classList.toggle("mm-visually-hidden", labelHidden);
    if (hintText) {
      hint.textContent = hintText;
      label.after(hint);
      input.setAttribute("aria-describedby", "mm-palette-hint");
    } else {
      hint.remove();
      input.removeAttribute("aria-describedby");
    }
    input.value = value ?? "";
    if (interaction.items) {
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-controls", "mm-palette-list");
      input.setAttribute("aria-expanded", "true");
      dialog.append(list);
      showItems();
    } else {
      for (const name of ["role", "aria-controls", "aria-expanded", "aria-activedescendant"]) {
        input.removeAttribute(name);
      }
      list.remove();
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    input.focus();
    input.select();
  }

  function showItems() {
    shown = current.items.filter((item) => matchesQuery(item.title, input.value));
    activeIndex = 0;
    list.replaceChildren(
      ...shown.map((item, index) =>
        h(
          "li",
          {
            class: "mm-palette-item",
            id: `mm-palette-item-${index}`,
            role: "option",
            "aria-selected": "false",
            onClick: () => pick(index),
          },
          item.title,
          item.hint && [" ", h("span", { class: "mm-palette-item-hint" }, item.hint)],
          item.keys?.length > 0 && [" ", h("span", { class: "mm-palette-keys" }, item.keys.join(", "))],
        ),
      ),
    );
    markActive();
  }

  function markActive() {
    [...list.children].forEach((item, index) => {
      const active = index === activeIndex;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-selected", String(active));
      if (active) {
        item.scrollIntoView({ block: "nearest" });
      }
    });
    if (shown.length > 0) {
      input.setAttribute("aria-activedescendant", `mm-palette-item-${activeIndex}`);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function pick(index) {
    const item = shown[index];
    if (!item) {
      return;
    }
    const resolve = current.resolve;
    current = null;
    dialog.close();
    resolve(item.id);
  }

  input.addEventListener("input", () => {
    if (current?.items) {
      showItems();
    }
  });

  input.addEventListener("keydown", (event) => {
    if (!current || event.isComposing) {
      return;
    }
    if (current.items && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (shown.length > 0) {
        activeIndex = (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
        markActive();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current.items) {
        pick(activeIndex);
      } else {
        const value = input.value.trim();
        const resolve = current.resolve;
        current = null;
        dialog.close();
        resolve(value === "" ? null : value);
      }
    }
  });

  // Escape, or anything else that closes the dialog, ends the interaction with null. The
  // close event comes after a new interaction may already have reopened the dialog.
  dialog.addEventListener("close", () => {
    if (!dialog.open) {
      finish(null);
    }
  });

  /**
   * Lists the commands that apply now and runs the one chosen.
   */
  async function showCommands() {
    const commands = host.availableCommands();
    const id = await new Promise((resolve) => {
      open({ resolve, items: commands }, { title: "Commands", labelHidden: true });
    });
    if (id !== null) {
      host.runCommand(id);
    }
  }

  /**
   * @param {{title: string, items: {id: string, title: string, hint?: string}[]}} options
   * @returns {Promise<string|null>} the chosen item's id, or null
   */
  function choose({ title, items }) {
    return new Promise((resolve) => {
      open({ resolve, items: items.map((item) => ({ ...item })) }, { title, labelHidden: false });
    });
  }

  /**
   * @param {{title: string, hint?: string, value?: string}} options
   * @returns {Promise<string|null>} the trimmed text, or null when empty or cancelled
   */
  function prompt({ title, hint: hintText, value }) {
    return new Promise((resolve) => {
      open({ resolve, items: null }, { title, hintText, value, labelHidden: false });
    });
  }

  return {
    showCommands,
    prompt,
    choose,
    isOpen: () => dialog.open,
  };
}
