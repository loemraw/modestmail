// An HTML email as plain text, for quoting it in a reply or carrying it in a forward.

const SKIPPED = new Set(["head", "script", "style", "template", "noscript", "title", "img"]);
const BLOCKS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "dt",
  "dd",
  "figure",
  "footer",
  "form",
  "header",
  "li",
  "main",
  "nav",
  "ol",
  "pre",
  "section",
  "table",
  "tr",
  "ul",
]);
const SET_APART = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);
const CELLS = new Set(["td", "th"]);
const SHOWN_LINK = /^(https?|mailto):/i;

/**
 * Writes HTML as plain text: blocks on lines of their own, paragraphs and headings set apart by a
 * blank line, list items after "- ", table cells separated by two spaces, and a link's address
 * after its text when the text doesn't already say it. The HTML is parsed inert: nothing in it
 * loads or runs.
 *
 * @param {string} html
 * @returns {string}
 */
export function htmlToText(html) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const writer = createWriter();
  if (parsed.body) {
    writer.writeChildren(parsed.body);
  }
  return writer.text();
}

function createWriter() {
  let output = "";
  let pendingSpace = false;
  let cellSeparator = "";
  let listMarker = "";
  let preDepth = 0;

  function atLineStart() {
    return output === "" || output.endsWith("\n");
  }

  function write(text) {
    if (atLineStart()) {
      output += listMarker;
      listMarker = "";
    } else {
      output += cellSeparator || (pendingSpace ? " " : "");
    }
    output += text;
    pendingSpace = false;
    cellSeparator = "";
  }

  function writeCollapsed(text) {
    const collapsed = text.replace(/\s+/g, " ");
    pendingSpace ||= collapsed.startsWith(" ");
    const words = collapsed.trim();
    if (words !== "") {
      write(words);
      pendingSpace = collapsed.endsWith(" ");
    }
  }

  function breakLine() {
    output += "\n";
    pendingSpace = false;
    cellSeparator = "";
  }

  function startLine() {
    if (!atLineStart()) {
      breakLine();
    }
    pendingSpace = false;
    cellSeparator = "";
  }

  function startBlankLine() {
    startLine();
    if (output !== "") {
      breakLine();
    }
  }

  function writeLinkAddress(link) {
    const href = (link.getAttribute("href") ?? "").trim();
    if (!SHOWN_LINK.test(href) || href === link.textContent.trim()) {
      return;
    }
    const spaceAfterLink = pendingSpace;
    pendingSpace = true;
    write(`<${href}>`);
    pendingSpace = spaceAfterLink;
  }

  function writeElement(element) {
    const name = element.localName;
    if (SKIPPED.has(name)) {
      return;
    }
    if (name === "br") {
      breakLine();
      return;
    }
    if (name === "hr") {
      startLine();
      write("---");
      startLine();
      return;
    }
    const setApart = SET_APART.has(name);
    const isBlock = setApart || BLOCKS.has(name);
    if (isBlock) {
      startLine();
    }
    if (setApart) {
      startBlankLine();
    }
    if (name === "li") {
      listMarker = "- ";
    }
    if (CELLS.has(name) && CELLS.has(element.previousElementSibling?.localName)) {
      cellSeparator = "  ";
    }
    if (name === "pre") {
      preDepth += 1;
    }
    writeChildren(element);
    if (name === "pre") {
      preDepth -= 1;
    }
    if (name === "a") {
      writeLinkAddress(element);
    }
    if (name === "li") {
      listMarker = "";
    }
    if (setApart) {
      startBlankLine();
    } else if (isBlock) {
      startLine();
    }
  }

  function writeChildren(parent) {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (preDepth > 0) {
          write(child.data);
        } else {
          writeCollapsed(child.data);
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        writeElement(child);
      }
    }
  }

  function text() {
    return output
      .replace(/ +$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  return { writeChildren, text };
}
