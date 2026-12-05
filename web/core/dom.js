/**
 * Creates an element.
 *
 * props are attributes (true sets an empty attribute; null, undefined and false leave it out),
 * plus `class`, plus functions under on<Event> keys, which become listeners: onClick listens
 * for "click". Children are strings, Nodes, arrays of children, or null, false and undefined,
 * which are skipped.
 *
 * @param {string} tag
 * @param {Object<string, any>} [props]
 * @param {...any} children
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) {
      continue;
    }
    if (/^on[A-Z]/.test(key) && typeof value === "function") {
      element.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      element.setAttribute(key, value === true ? "" : String(value));
    }
  }
  appendChildren(element, children);
  return element;
}

function appendChildren(element, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) {
      continue;
    }
    if (Array.isArray(child)) {
      appendChildren(element, child);
    } else if (child instanceof Node) {
      element.append(child);
    } else {
      element.append(String(child));
    }
  }
}
