// Showing an email: sanitised, then put in a frame that runs no scripts and loads nothing from
// the web until the person chooses Load remote content.

import DOMPurify from "../vendor/purify.es.mjs";
import { bodyImageParts, cidFromSrc, placeImages } from "./inline-images.js";
import { bodyParts } from "./thread.js";

// DOMPurify leaves out the body's colour attributes, which old mail sets its colours with.
const SANITISE_OPTIONS = { WHOLE_DOCUMENT: true, RETURN_DOM: true, ADD_ATTR: ["text", "link", "vlink", "alink"] };
const FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";
const EMAIL_ORIGIN = "https://email.invalid";
const POLICY = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri ${EMAIL_ORIGIN}`;
const POLICY_WITH_IMAGES =
  `default-src 'none'; style-src 'unsafe-inline'; img-src data: http: https:; font-src data:; form-action 'none'; base-uri ${EMAIL_ORIGIN}`;
const BASE_STYLE = [
  // The page's colours go on the root, not the body: an attribute such as the email's
  // <body bgcolor> loses to any rule for its own element.
  ":root { color-scheme: light; color: var(--text, #0b0c0c); background: var(--page, #fff); }",
  "body { margin: 0; padding: 16px; font-size: 16px; line-height: 1.5; font-family: var(--font, system-ui, sans-serif); " +
    "overflow-wrap: anywhere; }",
  // Without specificity, so that every link rule of the email's own wins, and not where the
  // email's body sets its link colours, which as attributes lose to any rule.
  ":where(body:not([link])) :where(a:any-link) { color: var(--link, LinkText); }",
  ".mm-text { white-space: pre-wrap; }",
  ".mm-image { display: block; max-width: 100%; height: auto; }",
  // The frame takes the email's height, so the email can't take the frame's: an email sized to
  // the frame (height: 100%, min-height: 100vh) would never fit it. Whatever still overflows,
  // such as an element sized in vh, scrolls inside the frame.
  "html, body { height: auto !important; min-height: 0 !important; }",
].join("\n");

const APP_MARKER_PREFIX = "data-mm-";
const REMOTE_PREFIX = "data-mm-remote-";
const CID_MARKER = "data-mm-cid";
const PART_MARKER = "data-mm-part";
const REMOTE_ATTRIBUTES = ["src", "background", "poster", "srcset"];
const LINK_ELEMENTS = new Set(["a", "area"]);
const FRAGMENT_LINK = /^\s*#/;
const HREF_ATTRIBUTES = ["href", "xlink:href"];
const ROOT_ATTRIBUTES = ["dir", "lang"];
const SVG_IMAGE_ELEMENTS = new Set(["image", "feImage"]);
const DATA_URL = /^\s*data:/i;
const CID_URL = /^\s*cid:/i;
const WEB_ADDRESS = /^\s*(?:https?:)?\/\//i;
const WEB_URL_IN_STYLE = /url\(\s*["']?(?:https?:|\/\/)/i;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;
const THEME_VARIABLES = ["--text", "--page", "--link", "--font"];
const SYSTEM_COLOURS = { "--page": "Canvas", "--text": "CanvasText", "--link": "LinkText" };
const COLOUR_SCHEME_META = 'meta[name="color-scheme"], meta[name="supported-color-schemes"]';
const DARK = /\bdark\b/i;
const DARK_MEDIA_QUERY = /prefers-color-scheme\s*:\s*dark/i;
const DARK_COLOUR_SCHEME = /color-scheme\s*:[^;}]*\bdark\b/i;

// A form's fields hide its own properties of the same name (<input name="getAttributeNames">),
// so the hook calls Element's own methods.
const { getAttributeNames, getAttribute, setAttribute, removeAttribute } = Element.prototype;
const getLocalName = Object.getOwnPropertyDescriptor(Element.prototype, "localName").get;

let purifier = null;

function sanitiser() {
  if (!purifier) {
    const created = DOMPurify(window);
    // An unsupported DOMPurify returns what it is given, unsanitised.
    if (!created.isSupported) {
      throw new Error("This browser can't sanitise email, so email can't be shown.");
    }
    created.addHook("uponSanitizeElement", removeCommentTokens);
    created.addHook("afterSanitizeAttributes", rewriteAttributes);
    purifier = created;
  }
  return purifier;
}

// Mail written for old clients wraps its styles in <!-- -->, which CSS ignores but DOMPurify
// takes for markup, dropping the whole style element. This hook runs before that check.
function removeCommentTokens(node, data) {
  if (data.tagName === "style") {
    node.textContent = node.textContent.replaceAll("<!--", "").replaceAll("-->", "");
  }
}

function rewriteAttributes(element) {
  const localName = getLocalName.call(element);
  for (const name of getAttributeNames.call(element)) {
    if (name.startsWith(APP_MARKER_PREFIX)) {
      removeAttribute.call(element, name);
    }
  }

  if (LINK_ELEMENTS.has(localName)) {
    // A link to a part of the email has nowhere to go: links open in a new tab, which doesn't
    // hold the email.
    if (HREF_ATTRIBUTES.some((name) => FRAGMENT_LINK.test(getAttribute.call(element, name) ?? ""))) {
      for (const name of [...HREF_ATTRIBUTES, "target"]) {
        removeAttribute.call(element, name);
      }
    } else {
      setAttribute.call(element, "target", "_blank");
      setAttribute.call(element, "rel", "noopener noreferrer");
    }
  }

  for (const name of REMOTE_ATTRIBUTES) {
    const value = getAttribute.call(element, name);
    if (value === null || DATA_URL.test(value)) {
      continue;
    }
    setAttribute.call(element, name === "src" && CID_URL.test(value) ? CID_MARKER : REMOTE_PREFIX + name, value);
    removeAttribute.call(element, name);
  }

  if (SVG_IMAGE_ELEMENTS.has(localName)) {
    for (const name of HREF_ATTRIBUTES) {
      const value = getAttribute.call(element, name);
      if (value !== null && !DATA_URL.test(value)) {
        setAttribute.call(element, REMOTE_PREFIX + "href", value);
        removeAttribute.call(element, name);
      }
    }
  }
}

function plainTextBlock(target, text) {
  const block = target.createElement("div");
  block.className = "mm-text";
  let end = 0;
  for (const match of text.matchAll(URL_IN_TEXT)) {
    block.append(text.slice(end, match.index));
    const link = target.createElement("a");
    link.setAttribute("href", match[0]);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.textContent = match[0];
    block.append(link);
    end = match.index + match[0].length;
  }
  block.append(text.slice(end));
  return block;
}

function bodyImage(target, part) {
  const image = target.createElement("img");
  image.className = "mm-image";
  image.setAttribute(PART_MARKER, part.partId);
  image.setAttribute("alt", part.name);
  return image;
}

function copyAttributes(from, to, names = from.getAttributeNames()) {
  for (const name of names) {
    const value = from.getAttribute(name);
    if (value !== null) {
      to.setAttribute(name, value);
    }
  }
}

// An inert document, which loads nothing: the email's parts, sanitised, put together. The first
// HTML part's body attributes, and its root's direction and language, become the document's.
function buildContent(parts) {
  const content = document.implementation.createHTMLDocument("");
  const firstHtml = parts.find((part) => part.kind === "html");
  for (const part of parts) {
    if (part.kind === "html") {
      const sanitised = sanitiser().sanitize(part.value, SANITISE_OPTIONS);
      const body = sanitised.querySelector("body");
      if (part === firstHtml) {
        copyAttributes(sanitised, content.documentElement, ROOT_ATTRIBUTES);
        copyAttributes(body, content.body);
      }
      for (const style of sanitised.querySelectorAll("head style")) {
        content.head.append(content.importNode(style, true));
      }
      for (const child of body.childNodes) {
        content.body.append(content.importNode(child, true));
      }
    } else if (part.kind === "image") {
      content.body.append(bodyImage(content, part));
    } else {
      content.body.append(plainTextBlock(content, part.value));
    }
  }
  return content;
}

function referencedCids(content) {
  const cids = new Set();
  for (const element of content.querySelectorAll(`[${CID_MARKER}]`)) {
    cids.add(cidFromSrc(element.getAttribute(CID_MARKER)));
  }
  return [...cids];
}

function removeBodyImages(content, partIds) {
  for (const image of content.querySelectorAll(`[${PART_MARKER}]`)) {
    if (partIds.has(image.getAttribute(PART_MARKER))) {
      image.remove();
    }
  }
}

function showImageIn(doc, target, dataUrl) {
  const [marker, isTarget] =
    "cid" in target
      ? [CID_MARKER, (value) => cidFromSrc(value) === target.cid]
      : [PART_MARKER, (value) => value === target.partId];
  for (const element of doc.querySelectorAll(`[${marker}]`)) {
    if (isTarget(element.getAttribute(marker))) {
      element.setAttribute("src", dataUrl);
      element.removeAttribute(marker);
    }
  }
}

function hasWebImages(content) {
  for (const element of content.querySelectorAll("*")) {
    if (element.getAttributeNames().some((name) => name.startsWith(REMOTE_PREFIX))) {
      return true;
    }
    if (WEB_URL_IN_STYLE.test(element.getAttribute("style") ?? "")) {
      return true;
    }
  }
  return [...content.querySelectorAll("style")].some((style) => WEB_URL_IN_STYLE.test(style.textContent));
}

// DOMPurify drops meta elements, so they are looked for in the raw HTML, parsed into an inert
// document.
function declaresDarkSupport(parts, content) {
  for (const part of parts) {
    if (part.kind !== "html") {
      continue;
    }
    const raw = new DOMParser().parseFromString(part.value, "text/html");
    if ([...raw.querySelectorAll(COLOUR_SCHEME_META)].some((meta) => DARK.test(meta.getAttribute("content") ?? ""))) {
      return true;
    }
  }
  return [...content.querySelectorAll("style")].some(
    (style) => DARK_MEDIA_QUERY.test(style.textContent) || DARK_COLOUR_SCHEME.test(style.textContent),
  );
}

// The frame's preferred colour scheme follows the iframe element's, so with the same
// color-scheme its light-dark() values resolve as they do in the page.
function followPageColourScheme(frame, root) {
  root.style.setProperty("color-scheme", getComputedStyle(frame).colorScheme);
}

function useThemeColours(frame, root) {
  followPageColourScheme(frame, root);
  const pageStyle = getComputedStyle(document.documentElement);
  for (const name of THEME_VARIABLES) {
    const value = pageStyle.getPropertyValue(name).trim();
    if (value !== "") {
      root.style.setProperty(name, value);
    }
  }
}

function useSystemColours(frame, root) {
  followPageColourScheme(frame, root);
  for (const [name, value] of Object.entries(SYSTEM_COLOURS)) {
    root.style.setProperty(name, value);
  }
}

// Only absolute web addresses come back: an email has no address of its own for a relative one.
function isWebAddress(name, value) {
  return name === "srcset" ? value.split(",").every((candidate) => WEB_ADDRESS.test(candidate)) : WEB_ADDRESS.test(value);
}

function restoreWebImages(shown) {
  for (const element of [shown.body, ...shown.body.querySelectorAll("*")]) {
    for (const marker of element.getAttributeNames()) {
      if (!marker.startsWith(REMOTE_PREFIX)) {
        continue;
      }
      const name = marker.slice(REMOTE_PREFIX.length);
      const value = element.getAttribute(marker);
      if (isWebAddress(name, value)) {
        element.setAttribute(name, value);
        element.removeAttribute(marker);
      }
    }
  }
}

// The policy is in the skeleton, so that it is in force before any of the email arrives. The
// email's relative URLs resolve against an address that never resolves (.invalid), rather than
// against the app's own.
function skeleton(policy) {
  return (
    `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<base href="${EMAIL_ORIGIN}/"><style>${BASE_STYLE}</style></head><body></body></html>`
  );
}

// The document's scrollHeight is never less than the frame's own height, so it is measured with
// the frame at no height; otherwise the frame could grow but never shrink, and an element sized
// to the frame (100vh) would grow it each time. The frame's parent keeps its height meanwhile,
// so that the page around it doesn't shrink and lose its scroll position.
function fitToContent(frame) {
  const root = frame.contentDocument?.documentElement;
  if (!root) {
    return;
  }
  const parent = frame.parentElement;
  const parentMinHeight = parent?.style.minHeight ?? "";
  if (parent) {
    parent.style.minHeight = `${parent.offsetHeight}px`;
  }
  frame.style.height = "0px";
  const height = root.scrollHeight;
  frame.style.height = `${height}px`;
  // A horizontal scrollbar, for an email wider than the frame, takes its height from the frame's.
  const scrollbarHeight = frame.contentWindow.innerHeight - root.clientHeight;
  if (scrollbarHeight > 0) {
    frame.style.height = `${height + scrollbarHeight}px`;
  }
  if (parent) {
    parent.style.minHeight = parentMinHeight;
  }
}

// The page's key handlers listen in the page, which doesn't see keys pressed in the frame. Each
// one, except a key typed into a field the email contains, arrives there as a copy on the frame
// element, and preventing the copy prevents the key.
function passKeyToPage(frame, event) {
  if (event.target.closest("input, textarea, select, [contenteditable]") !== null) {
    return;
  }
  const copy = new KeyboardEvent("keydown", {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    repeat: event.repeat,
    bubbles: true,
    cancelable: true,
  });
  frame.dispatchEvent(copy);
  if (copy.defaultPrevented) {
    event.preventDefault();
  }
}

/**
 * @typedef {Object} ShownEmail
 * @property {HTMLIFrameElement} element The frame the email is shown in.
 * @property {boolean} hasWebImages Whether the email has images from the web, which aren't loaded.
 * @property {() => void} loadImages Shows the email again with its images from the web.
 * @property {{bodyImages: Object[], cidImages: Map<string, Object>}} images Where the email's own
 *   images show, as placeImages gives it: the parts shown as images in the body, and the part each
 *   content id the email's cid: URLs name shows.
 * @property {(target: {cid: string}|{partId: string}, dataUrl: string) => void} showImage Gives
 *   dataUrl as their src to the elements target names: those whose cid: URL names target.cid, or
 *   the image that stands for the body part target.partId. The frame isn't reloaded, and the
 *   image stays when loadImages shows the email again.
 */

/**
 * Shows an email's body: sanitised with DOMPurify, in a sandboxed frame that never runs
 * scripts and, until loadImages is called, loads nothing from the web. Links open in a new tab.
 * Each of images.bodyImages is an image in its place among the body's parts, and each of
 * images.cidImages shows only where the email's cid: URLs name it; all are empty until showImage
 * gives them their src. A plain-text email takes the theme's font, colours and colour scheme; an
 * HTML email keeps its own look on a light page, unless it declares it supports dark mode, when
 * it follows the page's colour scheme. A key pressed in the frame, except one typed into a
 * field the email contains, arrives in the page as a keydown on the frame element; preventing
 * that prevents the key.
 *
 * @param {Object} email With from, htmlBody, attachments and bodyValues.
 * @param {Object} [options]
 * @param {boolean} [options.canDownload] Whether the session gives parts a download URL; without
 *   one the email shows none of its own images.
 * @returns {ShownEmail}
 * @throws {Error} The browser can't sanitise email.
 */
export function showEmail(email, { canDownload = false } = {}) {
  const imagePartIds = new Set(bodyImageParts(email, { canDownload }).map((part) => part.partId));
  const parts = bodyParts(email, { imagePartIds });
  const content = buildContent(parts);
  const images = placeImages(email, referencedCids(content), { canDownload });
  removeBodyImages(content, new Set([...images.cidImages.values()].map((part) => part.partId)));
  let useColours = null;
  if (!parts.some((part) => part.kind === "html")) {
    useColours = useThemeColours;
  } else if (declaresDarkSupport(parts, content)) {
    useColours = useSystemColours;
  }
  const sender = email.from?.[0];
  const frame = document.createElement("iframe");
  frame.className = "mm-email-body";
  frame.setAttribute("sandbox", FRAME_SANDBOX);
  frame.setAttribute("title", `Email from ${sender?.name || sender?.email || "Unknown sender"}`);
  // The frame is hidden until the email is in it, here and when Load remote content reloads it: its
  // skeleton alone shows a light page, which would flash before a dark theme's colours arrive.
  frame.style.visibility = "hidden";

  let imagesAllowed = false;
  let observer = null;
  frame.addEventListener("load", () => {
    const shown = frame.contentDocument;
    // Only a skeleton has the policy; the email goes into no other document.
    if (shown?.URL !== "about:srcdoc") {
      return;
    }
    useColours?.(frame, shown.documentElement);
    copyAttributes(content.documentElement, shown.documentElement);
    copyAttributes(content.body, shown.body);
    for (const style of content.head.querySelectorAll("style")) {
      shown.head.append(shown.importNode(style, true));
    }
    for (const child of content.body.childNodes) {
      shown.body.append(shown.importNode(child, true));
    }
    if (imagesAllowed) {
      restoreWebImages(shown);
    }
    shown.addEventListener("keydown", (event) => passKeyToPage(frame, event));
    fitToContent(frame);
    observer?.disconnect();
    // Fitting can resize what the observer watches, which from inside its own callback the
    // browser reports as an error; the next frame is soon enough.
    observer = new ResizeObserver(() => requestAnimationFrame(() => fitToContent(frame)));
    observer.observe(shown.documentElement);
    frame.style.visibility = "";
  });
  frame.srcdoc = skeleton(POLICY);

  return {
    element: frame,
    hasWebImages: hasWebImages(content),
    loadImages() {
      imagesAllowed = true;
      frame.style.visibility = "hidden";
      frame.srcdoc = skeleton(POLICY_WITH_IMAGES);
    },
    images,
    showImage(target, dataUrl) {
      showImageIn(content, target, dataUrl);
      const shown = frame.contentDocument;
      if (shown?.URL === "about:srcdoc") {
        showImageIn(shown, target, dataUrl);
      }
    },
  };
}
