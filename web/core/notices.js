// Notices: messages over the panes, in their top right corner, that stay until they're dismissed.

import { h } from "./dom.js";

/**
 * Adds the notice area to container.
 *
 * @param {HTMLElement} container
 * @returns {{show: (text: string) => () => void}} show adds a notice after those already shown
 *   and returns the function that dismisses it.
 */
export function createNotices(container) {
  const area = h("section", { class: "mm-notices", "aria-label": "Notices" });
  container.append(area);

  function show(text) {
    const button = h("button", { type: "button", class: "mm-notice-dismiss" }, "Dismiss");
    const notice = h("div", { class: "mm-notice", role: "alert" }, h("p", { class: "mm-notice-text" }, text), button);

    function dismiss() {
      const hadFocus = document.activeElement === button;
      const next = notice.nextElementSibling;
      notice.remove();
      if (hadFocus) {
        (next?.querySelector(".mm-notice-dismiss") ?? document.body).focus();
      }
    }

    button.addEventListener("click", dismiss);
    area.append(notice);
    return dismiss;
  }

  return { show };
}
