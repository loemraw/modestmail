// Showing an email. Every email is sanitised before plugins see it, and is shown in a frame
// that can't run scripts and can load only what its Content-Security-Policy allows.

import DOMPurify from "../vendor/purify.es.mjs";
import { isInlineImageType } from "./jmap.js";

const PURIFY_CONFIG = { WHOLE_DOCUMENT: true, RETURN_DOM: true, ADD_ATTR: ["target"] };
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;
const REMOTE_ATTRIBUTES = ["src", "background", "poster", "srcset"];
const REMOTE_PREFIX = "data-mm-remote-";
const LINK_ELEMENTS = new Set(["a", "area"]);
// SVG elements that load an image from their href; DOMPurify keeps both spellings on them.
const SVG_IMAGE_ELEMENTS = new Set(["image", "feImage"]);
const DATA_URL = /^\s*data:/i;
const ABSOLUTE_URL = /^\s*(https?:)?\/\//i;
const READER_VARIABLES = [
  "--reader-font",
  "--reader-text",
  "--reader-page",
  "--reader-link",
  "--reader-html-text",
  "--reader-html-page",
  "--reader-html-link",
];
const FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

let purifier = null;

function sanitiser() {
  if (!purifier) {
    purifier = DOMPurify(window);
    // An unsupported DOMPurify returns its input unchanged.
    if (!purifier.isSupported) {
      throw new Error("This browser can't sanitise email, so email can't be shown.");
    }
    purifier.addHook("afterSanitizeAttributes", rewriteAttributes);
  }
  return purifier;
}

function rewriteAttributes(element) {
  if (element.nodeType !== Node.ELEMENT_NODE) {
    return;
  }
  // These attributes are the app's own markers; an email doesn't get to set them.
  for (const name of element.getAttributeNames()) {
    if (name.startsWith("data-mm-")) {
      element.removeAttribute(name);
    }
  }

  if (LINK_ELEMENTS.has(element.localName)) {
    element.setAttribute("target", "_blank");
    element.setAttribute("rel", "noopener noreferrer");
  }

  for (const name of REMOTE_ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (value === null || DATA_URL.test(value)) {
      continue;
    }
    if (name === "src" && /^\s*cid:/i.test(value)) {
      element.setAttribute("data-mm-cid", value.trim().slice(4).replace(/^<|>$/g, ""));
    } else {
      element.setAttribute(REMOTE_PREFIX + name, value);
    }
    element.removeAttribute(name);
  }

  if (SVG_IMAGE_ELEMENTS.has(element.localName)) {
    for (const name of ["xlink:href", "href"]) {
      const value = element.getAttribute(name);
      if (value !== null && !DATA_URL.test(value)) {
        element.setAttribute(`${REMOTE_PREFIX}href`, value);
        element.removeAttribute(name);
      }
    }
  }
}

// Only absolute http(s) addresses are restored: a relative one would load from this page's
// own origin.
function isRemoteAddress(name, value) {
  return name === "srcset" ? value.split(",").every((candidate) => ABSOLUTE_URL.test(candidate)) : ABSOLUTE_URL.test(value);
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

/**
 * Builds a sanitised Document from an email's htmlBody parts, in order: HTML through
 * DOMPurify, plain text escaped with its links made clickable, and images of the inline image
 * types as <img data-mm-cid>. Every link opens in a new tab, and every image source that
 * isn't a data: URL is moved to a data-mm-cid or data-mm-remote-* attribute.
 *
 * @param {Object} email  with htmlBody and bodyValues
 * @returns {Document}
 */
export function buildDocument(email) {
  const result = document.implementation.createHTMLDocument("");
  for (const part of email.htmlBody ?? []) {
    const type = (part.type ?? "").toLowerCase();
    const value = email.bodyValues?.[part.partId]?.value;
    if (type === "text/html" && typeof value === "string") {
      const sanitised = sanitiser().sanitize(value, PURIFY_CONFIG);
      if (!(sanitised instanceof Node)) {
        throw new Error("Sanitising the email didn't produce a document.");
      }
      for (const style of sanitised.querySelectorAll("head style")) {
        result.head.append(result.importNode(style, true));
      }
      for (const child of sanitised.querySelector("body")?.childNodes ?? []) {
        result.body.append(result.importNode(child, true));
      }
    } else if (type === "text/plain" && typeof value === "string") {
      result.body.append(plainTextBlock(result, value));
    } else if (isInlineImageType(type)) {
      const image = result.createElement("img");
      // An inline image part may have no Content-ID; its part id finds it instead.
      image.setAttribute("data-mm-cid", part.cid ?? part.partId);
      image.setAttribute("alt", part.name ?? "");
      result.body.append(image);
    }
  }
  return result;
}

/**
 * Restores remote image sources if allowed, and points each data-mm-cid element at its
 * part's blob when that part is of an inline image type.
 *
 * @returns {Promise<Set<string>>} the part ids shown inline, to leave out of the attachments
 */
async function finishDocument(target, { email, allowRemoteImages, download, trackObjectUrl }) {
  if (allowRemoteImages) {
    for (const element of target.querySelectorAll("*")) {
      for (const name of element.getAttributeNames()) {
        const value = element.getAttribute(name);
        if (name.startsWith(REMOTE_PREFIX) && isRemoteAddress(name.slice(REMOTE_PREFIX.length), value)) {
          element.setAttribute(name.slice(REMOTE_PREFIX.length), value);
          element.removeAttribute(name);
        }
      }
    }
  }

  const candidates = [...(email.attachments ?? []), ...(email.htmlBody ?? [])].filter((part) => isInlineImageType(part.type));
  const inlined = new Set();
  const objectUrls = new Map();
  const loads = [...target.querySelectorAll("[data-mm-cid]")].map(async (element) => {
    const id = element.getAttribute("data-mm-cid");
    const part = candidates.find((candidate) => candidate.cid === id) ?? candidates.find((candidate) => candidate.partId === id);
    if (!part) {
      return;
    }
    inlined.add(part.partId);
    if (!objectUrls.has(part.partId)) {
      objectUrls.set(
        part.partId,
        download(part.blobId, { type: part.type, name: part.name ?? undefined }).then((blob) => {
          const url = URL.createObjectURL(blob);
          trackObjectUrl(url);
          return url;
        }),
      );
    }
    try {
      element.setAttribute("src", await objectUrls.get(part.partId));
    } catch (error) {
      console.error(`Couldn't load the inline image ${id}:`, error);
    }
  });
  await Promise.all(loads);
  return inlined;
}

/**
 * The stylesheet the frame starts with: the page's color-scheme and reader variables,
 * copied from the page's computed style.
 *
 * @param {{html: boolean}} options  whether the email has an HTML part
 * @returns {string}
 */
export function readerStyleSheet({ html }) {
  const computed = getComputedStyle(document.documentElement);
  const variables = READER_VARIABLES.map((name) => `${name}: ${computed.getPropertyValue(name).trim() || "initial"};`);
  const colours = html ? "html-" : "";
  return [
    `:root { color-scheme: ${computed.colorScheme || "normal"}; ${variables.join(" ")} }`,
    "html, body { box-sizing: border-box; }",
    `body { margin: 0; padding: 1rem; overflow-wrap: anywhere; color: var(--reader-${colours}text); background: var(--reader-${colours}page); }`,
    "img { max-width: 100%; height: auto; }",
    ".mm-text { white-space: pre-wrap; font-family: var(--reader-font); }",
    `a { color: var(--reader-${colours}link); }`,
  ].join("\n");
}

/**
 * The frame's whole document: the Content-Security-Policy, links opening in a new tab, the
 * reader's stylesheet, then the email's styles and body.
 *
 * @param {Document} source
 * @param {{allowRemoteImages: boolean, styleSheet: string}} options
 * @returns {string}
 */
export function frameDocument(source, { allowRemoteImages, styleSheet }) {
  const images = allowRemoteImages ? "data: blob: https: http:" : "data: blob:";
  const policy = `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'`;
  return (
    `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<base target="_blank"><style>${styleSheet}</style>${source.head.innerHTML}</head>` +
    `<body>${source.body.innerHTML}</body></html>`
  );
}

// Links open in a new tab, which for "#part" would be this app; within the email it scrolls
// to the part instead.
function followFragmentLink(event) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    return;
  }
  const href = event.target.closest?.("a, area")?.getAttribute("href");
  if (!href || !href.startsWith("#") || href.length < 2) {
    return;
  }
  event.preventDefault();
  let name = href.slice(1);
  try {
    name = decodeURIComponent(name);
  } catch {
    // A fragment that isn't valid percent-encoding is looked up as written.
  }
  const emailDocument = event.currentTarget;
  const target =
    emailDocument.getElementById(name) ?? [...emailDocument.querySelectorAll("a[name]")].find((anchor) => anchor.getAttribute("name") === name);
  target?.scrollIntoView();
}

function createFrame(content, title, onKeydown) {
  const frame = document.createElement("iframe");
  frame.className = "mm-email-body";
  frame.setAttribute("sandbox", FRAME_SANDBOX);
  frame.setAttribute("title", title);
  frame.style.height = "0px";
  let observer = null;
  let shown = null;
  let disposed = false;
  // Measured at no height, so that an email sized to its frame (height: 100%, 100vh) can't
  // keep growing it. The zero height is never painted: all of this runs before the next frame.
  // The parent keeps its height meanwhile, so the page doesn't shrink and lose its scroll.
  const fit = () => {
    const root = frame.contentDocument?.documentElement;
    if (root) {
      const parent = frame.parentElement;
      const previousMinHeight = parent?.style.minHeight;
      if (parent) {
        parent.style.minHeight = `${parent.offsetHeight}px`;
      }
      frame.style.height = "0px";
      frame.style.height = `${root.scrollHeight}px`;
      if (parent) {
        parent.style.minHeight = previousMinHeight;
      }
    }
  };
  const stopListening = () => {
    shown?.removeEventListener("keydown", onKeydown);
    shown?.removeEventListener("load", fit, true);
    shown?.removeEventListener("click", followFragmentLink);
  };
  const loaded = new Promise((resolve) => {
    frame.addEventListener("load", () => {
      observer?.disconnect();
      stopListening();
      fit();
      shown = disposed ? null : frame.contentDocument;
      if (shown) {
        observer = new ResizeObserver(fit);
        observer.observe(shown.documentElement);
        if (shown.body) {
          observer.observe(shown.body);
        }
        shown.addEventListener("load", fit, true);
        shown.addEventListener("keydown", onKeydown);
        shown.addEventListener("click", followFragmentLink);
      }
      resolve();
    });
  });
  frame.srcdoc = content;
  return {
    frame,
    loaded,
    dispose() {
      disposed = true;
      observer?.disconnect();
      stopListening();
    },
  };
}

/**
 * Shows one email: sanitises it, runs the render event, finishes the document, and writes
 * it into a sandboxed frame.
 *
 * @param {Object} email
 * @param {Object} dependencies
 * @param {(event: string, payload: Object) => Promise<void>} dependencies.emit
 * @param {(blobId: string, details: Object) => Promise<Blob>} dependencies.download
 * @param {(url: string) => void} dependencies.trackObjectUrl  revokes the URL when the reader closes
 * @param {(event: KeyboardEvent) => void} dependencies.onKeydown  hears keys pressed inside the frame
 * @returns {Promise<{frame: HTMLIFrameElement, loaded: Promise<void>, dispose: () => void, inlinedPartIds: Set<string>}>}
 *   loaded settles once the frame has loaded and been sized
 */
export async function renderEmailBody(email, { emit, download, trackObjectUrl, onKeydown }) {
  const target = buildDocument(email);
  const event = { email, document: target, allowRemoteImages: false };
  await emit("render", event);
  const allowRemoteImages = event.allowRemoteImages === true;
  const inlinedPartIds = await finishDocument(target, { email, allowRemoteImages, download, trackObjectUrl });
  const html = (email.htmlBody ?? []).some((part) => (part.type ?? "").toLowerCase() === "text/html");
  const content = frameDocument(target, { allowRemoteImages, styleSheet: readerStyleSheet({ html }) });
  const sender = email.from?.[0];
  const { frame, loaded, dispose } = createFrame(content, `Email from ${sender ? sender.name || sender.email : "an unknown sender"}`, onKeydown);
  return { frame, loaded, dispose, inlinedPartIds };
}
