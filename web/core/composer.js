// The composer: a dialog for writing a plain-text email and sending it.

import {
  buildEmailCall,
  buildKeywordCall,
  buildSubmissionCall,
  createdId,
  fetchSendingSetup,
  NotCreated,
  parseAddresses,
} from "./compose.js";
import { h } from "./dom.js";
import { MethodError, RequestRefused, SUBMISSION_CAPABILITY } from "./jmap.js";
import { formatSize } from "./thread.js";

const DISCARD_QUESTION = "Discard this message?";
const REFUSED = "The mail server refused the request. Reload the page and sign in again.";
const NEW_MESSAGE = "New message";
const STATE_CLASSES = { uploading: "is-uploading", failed: "is-failed" };
const EDITOR_METHODS = ["getText", "setText", "focus", "setReadOnly"];

let composer = null;
let replacementEditor = null;
let messageEditorReplaced = false;

/**
 * @typedef {Object} MessageEditor
 * @property {Element} element  shown in the message field, where the textarea would be
 * @property {() => string} getText  the message's text
 * @property {(text: string) => void} setText  replaces the text, puts the caret at its start and
 *   scrolls to the top; called while the composer is closed too
 * @property {() => void} focus  moves keyboard focus into the editor
 * @property {(readOnly: boolean) => void} setReadOnly  true while the email is being sent, when the
 *   text must not change; false afterwards
 */

/**
 * Keeps a plugin's editor to replace the composer's message field, a textarea. The composer takes
 * it up when it next opens from closed while no email is being sent, carrying over the field's
 * text; until then it keeps its field. If the editor's setText throws then, the composer keeps
 * its field for good and reports the error.
 *
 * Throws a TypeError naming the problem when editor isn't an object, its element isn't an Element,
 * one of getText, setText, focus and setReadOnly isn't a function, or the editor has already been
 * replaced. A call that throws changes nothing.
 *
 * @param {MessageEditor} editor
 */
export function setMessageEditor(editor) {
  if (typeof editor !== "object" || editor === null) {
    throw new TypeError("setMessageEditor needs an object.");
  }
  if (!(editor.element instanceof Element)) {
    throw new TypeError("setMessageEditor needs element: a DOM Element.");
  }
  for (const method of EDITOR_METHODS) {
    if (typeof editor[method] !== "function") {
      throw new TypeError(`setMessageEditor needs ${method}: a function.`);
    }
  }
  if (messageEditorReplaced) {
    throw new TypeError("setMessageEditor has already been called: the message editor was replaced once.");
  }
  messageEditorReplaced = true;
  replacementEditor = editor;
}

// A file of your own as the email carries it; a forwarded part is carried as it is.
function carriedPart(attachment) {
  return "state" in attachment ? { blobId: attachment.blobId, type: attachment.type, name: attachment.name } : attachment;
}

/**
 * Opens the page's one composer. Escape in it does what its Discard button does.
 *
 * With values in `initial`, the composer is filled with them; if it already holds a message with
 * anything written or attached, it asks first, and keeps that message if the answer is no. With no
 * values, the composer is shown as it is. While a message is being sent, the composer is only
 * shown.
 *
 * Files of your own, chosen with Attach files or dropped on the composer, are uploaded as soon as
 * they are added, and Send waits for them.
 *
 * Besides the fields, `initial` holds what is kept with the message until it is sent or
 * discarded: the composer's title, the attachments carried over from another email, the
 * Message-IDs the message replies to, and the keyword its original gets once it is sent.
 *
 * @param {Object} options
 * @param {(methodCalls: Array, options?: {using?: string[]}) => Promise<Object>} options.request
 * @param {string} options.username The session's username, which chooses the identity to send from.
 * @param {{upload: (body: Blob, options: {type: string, signal: AbortSignal}) => Promise<{blobId: string}>,
 *   maxSize: number | null} | null} options.uploader `upload` uploads each file you attach, and
 *   `maxSize` is the largest it takes in bytes, or null if no limit is known. null when the mail
 *   server takes no uploads.
 * @param {Object} [options.initial]
 * @param {string} [options.initial.to]
 * @param {string} [options.initial.cc]
 * @param {string} [options.initial.subject]
 * @param {string} [options.initial.body]
 * @param {string} [options.initial.title] The heading and the dialog's label; "New message" by default.
 * @param {Array<{blobId: string, type: string, name: string | null, charset?: string}>} [options.initial.attachments]
 * @param {string[]} [options.initial.inReplyTo]
 * @param {string[]} [options.initial.references]
 * @param {{emailId: string, keyword: string}} [options.initial.answers] The email to give the keyword
 *   once the message is sent.
 */
export function openComposer({ request, username, uploader, initial = {} }) {
  composer ??= createComposer();
  composer.open({ request, username, uploader, initial });
}

function createTextareaEditor() {
  const textarea = h("textarea", { name: "body" });
  return {
    element: textarea,
    getText: () => textarea.value,
    setText: (text) => {
      textarea.value = text;
      textarea.setSelectionRange(0, 0);
      textarea.scrollTop = 0;
    },
    focus: () => textarea.focus(),
    setReadOnly: (readOnly) => {
      textarea.readOnly = readOnly;
    },
  };
}

function createComposer() {
  let account = null;
  let sending = false;
  let problem = null;
  let attachments = [];
  let threading = {};
  let answers = null;
  let attachmentList = null;
  let removeButtonOf = new Map();

  const fields = {
    to: h("input", { name: "to", type: "text", autocomplete: "off" }),
    cc: h("input", { name: "cc", type: "text", autocomplete: "off" }),
    subject: h("input", { name: "subject", type: "text" }),
  };
  let editor = createTextareaEditor();
  const sendButton = h("button", { type: "submit", class: "mm-send" }, "Send");
  const attachButton = h("button", { type: "button", class: "mm-attach", onClick: chooseFiles }, "Attach files");
  const fileInput = h("input", { type: "file", multiple: true, hidden: true, onChange: attachChosenFiles });
  const discardButton = h("button", { type: "button", class: "mm-discard", onClick: discard }, "Discard");
  const actions = h("div", { class: "mm-composer-actions" }, sendButton, discardButton);
  const title = h("h2", { class: "mm-composer-title" }, NEW_MESSAGE);
  let messageField = field("Message", editor.element, "mm-composer-message");
  const dialog = h(
    "dialog",
    {
      class: "mm-composer",
      "aria-label": NEW_MESSAGE,
      onKeydown: followKey,
      onCancel: discardOnCloseRequest,
      onDragenter: dragFilesOver,
      onDragover: dragFilesOver,
      onDragleave: dragOut,
      onDrop: dropFiles,
    },
    h(
      "form",
      { class: "mm-composer-form", onSubmit: submit },
      title,
      field("To", fields.to),
      field("Cc", fields.cc),
      field("Subject", fields.subject),
      messageField,
      actions,
    ),
  );
  document.body.append(dialog);

  function field(label, input, extraClass) {
    return h("label", { class: extraClass ? `mm-composer-field ${extraClass}` : "mm-composer-field" }, h("span", {}, label), input);
  }

  function hasContent() {
    return (
      Object.values(fields).some((input) => input.value !== "") ||
      editor.getText() !== "" ||
      attachments.length > 0
    );
  }

  function fill(values) {
    for (const [name, input] of Object.entries(fields)) {
      input.value = values[name] ?? "";
    }
    editor.setText(values.body ?? "");
    title.textContent = values.title ?? NEW_MESSAGE;
    dialog.setAttribute("aria-label", title.textContent);
    stopUploads(attachments);
    attachments = values.attachments ?? [];
    threading = { inReplyTo: values.inReplyTo, references: values.references };
    answers = values.answers ?? null;
    showAttachments();
    setProblem(null);
  }

  function showAttachments() {
    const [focusedAttachment] = [...removeButtonOf].find(([, button]) => button === document.activeElement) ?? [];
    attachmentList?.remove();
    attachmentList = null;
    removeButtonOf = new Map();
    if (attachments.length === 0) {
      return;
    }
    attachmentList = h(
      "ul",
      { class: "mm-composer-attachments", "aria-label": "Attachments" },
      attachments.map((attachment) => {
        const name = attachment.name || "Attachment";
        const stateClass = STATE_CLASSES[attachment.state];
        const status = attachment.state === "uploading" ? "Uploading…" : attachment.problem;
        const removeButton = h(
          "button",
          {
            type: "button",
            class: "mm-composer-attachment-remove",
            "aria-label": `Remove ${name}`,
            "aria-disabled": sending && "true",
            onClick: () => removeAttachment(attachment),
          },
          "Remove",
        );
        removeButtonOf.set(attachment, removeButton);
        return h(
          "li",
          { class: stateClass ? `mm-composer-attachment ${stateClass}` : "mm-composer-attachment" },
          h("span", { class: "mm-composer-attachment-name" }, name),
          status && h("span", { class: "mm-composer-attachment-status" }, status),
          removeButton,
        );
      }),
    );
    messageField.after(attachmentList);
    removeButtonOf.get(focusedAttachment)?.focus();
  }

  function canAttach() {
    return !sending && Boolean(account?.uploader);
  }

  function attachFiles(files) {
    if (!canAttach()) {
      return;
    }
    const { upload, maxSize } = account.uploader;
    for (const file of files) {
      const attachment = {
        name: file.name,
        type: file.type || "application/octet-stream",
        state: "uploading",
        blobId: null,
        problem: null,
        controller: null,
        done: null,
      };
      if (maxSize !== null && file.size > maxSize) {
        attachment.state = "failed";
        attachment.problem = `Too large: the mail server takes files up to ${formatSize(maxSize)}.`;
      } else {
        attachment.controller = new AbortController();
        attachment.done = upload(file, { type: attachment.type, signal: attachment.controller.signal }).then(
          ({ blobId }) => updateAttachment(attachment, { state: "ready", blobId }),
          (error) => {
            const message = error instanceof RequestRefused ? REFUSED : error.message;
            updateAttachment(attachment, { state: "failed", problem: `Couldn't upload: ${message}` });
          },
        );
      }
      attachments = [...attachments, attachment];
    }
    showAttachments();
  }

  function updateAttachment(attachment, changes) {
    if (attachment.controller.signal.aborted) {
      return;
    }
    Object.assign(attachment, changes);
    showAttachments();
  }

  function stopUploads(list) {
    for (const attachment of list) {
      if (attachment.state === "uploading") {
        attachment.controller.abort();
      }
    }
  }

  function chooseFiles() {
    if (sending) {
      return;
    }
    fileInput.click();
  }

  function attachChosenFiles() {
    const files = [...fileInput.files];
    fileInput.value = "";
    attachFiles(files);
  }

  function carriesFiles(event) {
    return event.dataTransfer?.types.includes("Files") ?? false;
  }

  // Dropped files are taken even when they can't be attached, or the browser would open them.
  function dragFilesOver(event) {
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    if (canAttach()) {
      dialog.classList.add("is-dropping");
    }
  }

  function dragOut(event) {
    if (!dialog.contains(event.relatedTarget)) {
      dialog.classList.remove("is-dropping");
    }
  }

  function dropFiles(event) {
    dialog.classList.remove("is-dropping");
    if (!carriesFiles(event)) {
      return;
    }
    event.preventDefault();
    attachFiles(event.dataTransfer.files);
  }

  function removeAttachment(attachment) {
    if (sending) {
      return;
    }
    stopUploads([attachment]);
    const position = attachments.indexOf(attachment);
    attachments = attachments.filter((kept) => kept !== attachment);
    showAttachments();
    const removeButtons = attachmentList?.querySelectorAll(".mm-composer-attachment-remove") ?? [];
    if (removeButtons.length > 0) {
      removeButtons[Math.min(position, removeButtons.length - 1)].focus();
    } else {
      editor.focus();
    }
  }

  function setProblem(message) {
    problem?.remove();
    problem = null;
    if (message !== null) {
      problem = h("p", { class: "mm-composer-problem", role: "alert" }, message);
      actions.before(problem);
    }
  }

  function show() {
    if (!dialog.open) {
      dialog.showModal();
    }
    (fields.to.value === "" ? fields.to : editor).focus();
  }

  function open({ request, username, uploader, initial }) {
    if (replacementEditor !== null && editor !== replacementEditor && !dialog.open && !sending) {
      useReplacementEditor();
    }
    if (!sending) {
      account = { request, username, uploader };
      if (uploader) {
        sendButton.after(attachButton, fileInput);
      } else {
        attachButton.remove();
        fileInput.remove();
      }
      const hasInitialValues = [...Object.keys(fields), "body"].some((name) => (initial[name] ?? "") !== "");
      if (!hasContent() || (hasInitialValues && confirm(DISCARD_QUESTION))) {
        fill(initial);
      }
    }
    show();
  }

  function useReplacementEditor() {
    try {
      replacementEditor.setText(editor.getText());
    } catch (error) {
      replacementEditor = null;
      reportError(error);
      return;
    }
    // A div, not a label: a label passes a click anywhere in it on to the first labelable element
    // in it, such as a button in the editor.
    const replacementField = h(
      "div",
      { class: "mm-composer-field mm-composer-message" },
      h("span", {}, "Message"),
      replacementEditor.element,
    );
    messageField.replaceWith(replacementField);
    messageField = replacementField;
    editor = replacementEditor;
  }

  function discard() {
    if (sending || (hasContent() && !confirm(DISCARD_QUESTION))) {
      return;
    }
    fill({});
    dialog.close();
  }

  function submit(event) {
    event.preventDefault();
    send();
  }

  function followKey(event) {
    sendOnControlEnter(event);
    discardOnEscape(event);
  }

  function sendOnControlEnter(event) {
    if (event.key !== "Enter" || event.isComposing || event.defaultPrevented) {
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      send();
    } else if (event.target instanceof HTMLInputElement) {
      // Enter in a one-line field would submit the form, and so send.
      event.preventDefault();
    }
  }

  function discardOnEscape(event) {
    if (event.key !== "Escape" || event.defaultPrevented) {
      return;
    }
    if (event.isComposing) {
      // This Escape ends a composition; prevented, it doesn't also ask to close the composer.
      event.preventDefault();
      return;
    }
    event.preventDefault();
    discard();
  }

  function discardOnCloseRequest(event) {
    // A file picker closed without a file sends a cancel that bubbles up from the file input;
    // only the dialog's own cancel is a request to close it.
    if (event.target !== dialog) {
      return;
    }
    event.preventDefault();
    discard();
  }

  function setSending(value) {
    sending = value;
    for (const input of Object.values(fields)) {
      input.readOnly = value;
    }
    editor.setReadOnly(value);
    const removeButtons = attachmentList?.querySelectorAll(".mm-composer-attachment-remove") ?? [];
    for (const button of [sendButton, attachButton, discardButton, ...removeButtons]) {
      if (value) {
        button.setAttribute("aria-disabled", "true");
      } else {
        button.removeAttribute("aria-disabled");
      }
    }
    sendButton.textContent = value ? "Sending…" : "Send";
  }

  async function markOriginal({ emailId, keyword }) {
    try {
      await account.request([buildKeywordCall(emailId, keyword)]);
    } catch {
      // The message is sent; the keyword only marks its original.
    }
  }

  async function destroyUnsent(emailId) {
    try {
      await account.request([["Email/set", { destroy: [emailId] }, "destroy"]]);
    } catch {
      // The problem to show is the one that stopped the send.
    }
  }

  async function submitEmail(setup, emailId) {
    try {
      const responses = await account.request([buildSubmissionCall({ ...setup, emailId })], { using: [SUBMISSION_CAPABILITY] });
      createdId(responses.send, "send");
    } catch (error) {
      if (error instanceof MethodError || error instanceof RequestRefused || error instanceof NotCreated) {
        await destroyUnsent(emailId);
        throw error;
      }
      // The server didn't answer that it didn't send the email, so it may have: the email is kept.
      throw new Error(`It isn't clear whether this message was sent (${error.message}). Check Sent before sending it again.`);
    }
  }

  async function send() {
    if (sending) {
      return;
    }
    const to = parseAddresses(fields.to.value);
    const cc = parseAddresses(fields.cc.value);
    const invalid = [...to.invalid, ...cc.invalid];
    if (invalid.length > 0) {
      setProblem(`Check these addresses: ${invalid.join(", ")}`);
      return;
    }
    if (to.addresses.length === 0 && cc.addresses.length === 0) {
      setProblem("Add at least one recipient.");
      return;
    }
    setProblem(null);
    setSending(true);
    const uploading = attachments.filter((attachment) => attachment.state === "uploading");
    await Promise.allSettled(uploading.map((attachment) => attachment.done));
    const unattached = attachments.filter((attachment) => attachment.state === "failed");
    if (unattached.length > 0) {
      setSending(false);
      const names = unattached.map((attachment) => attachment.name).join(", ");
      setProblem(`These files couldn't be attached: ${names}. Remove them to send.`);
      return;
    }
    const message = {
      to: to.addresses,
      cc: cc.addresses,
      subject: fields.subject.value,
      body: editor.getText(),
      ...threading,
      attachments: attachments.map(carriedPart),
    };
    const answered = answers;
    try {
      const setup = await fetchSendingSetup(account.request, account.username);
      const created = await account.request([buildEmailCall({ ...setup, ...message })]);
      await submitEmail(setup, createdId(created.draft, "draft"));
    } catch (error) {
      setSending(false);
      setProblem(error instanceof RequestRefused ? REFUSED : error.message);
      if (!dialog.open) {
        show();
      }
      return;
    }
    setSending(false);
    fill({});
    if (dialog.open) {
      dialog.close();
    }
    if (answered) {
      await markOriginal(answered);
    }
  }

  return { open };
}
