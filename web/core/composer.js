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

const DISCARD_QUESTION = "Discard this message?";
const REFUSED = "The mail server refused the request. Reload the page and sign in again.";
const NEW_MESSAGE = "New message";

let composer = null;

/**
 * Opens the page's one composer. Escape in it does what its Discard button does.
 *
 * With values in `initial`, the composer is filled with them; if it already holds a written
 * message, it asks first, and keeps that message if the answer is no. With no values, the
 * composer is shown as it is. While a message is being sent, the composer is only shown.
 *
 * Besides the fields, `initial` holds what is kept with the message until it is sent or
 * discarded: the composer's title, the attachments carried over from another email, the
 * Message-IDs the message replies to, and the keyword its original gets once it is sent.
 *
 * @param {Object} options
 * @param {(methodCalls: Array, options?: {using?: string[]}) => Promise<Object>} options.request
 * @param {string} options.username The session's username, which chooses the identity to send from.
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
export function openComposer({ request, username, initial = {} }) {
  composer ??= createComposer();
  composer.open({ request, username, initial });
}

function createComposer() {
  let account = null;
  let sending = false;
  let problem = null;
  let attachments = [];
  let threading = {};
  let answers = null;
  let attachmentList = null;

  const fields = {
    to: h("input", { name: "to", type: "text", autocomplete: "off" }),
    cc: h("input", { name: "cc", type: "text", autocomplete: "off" }),
    subject: h("input", { name: "subject", type: "text" }),
    body: h("textarea", { name: "body" }),
  };
  const sendButton = h("button", { type: "submit", class: "mm-send" }, "Send");
  const discardButton = h("button", { type: "button", class: "mm-discard", onClick: discard }, "Discard");
  const actions = h("div", { class: "mm-composer-actions" }, sendButton, discardButton);
  const title = h("h2", { class: "mm-composer-title" }, NEW_MESSAGE);
  const messageField = field("Message", fields.body, "mm-composer-message");
  const dialog = h(
    "dialog",
    { class: "mm-composer", "aria-label": NEW_MESSAGE, onKeydown: followKey, onCancel: discardOnCloseRequest },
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

  function hasText() {
    return Object.values(fields).some((input) => input.value !== "");
  }

  function fill(values) {
    for (const [name, input] of Object.entries(fields)) {
      input.value = values[name] ?? "";
    }
    title.textContent = values.title ?? NEW_MESSAGE;
    dialog.setAttribute("aria-label", title.textContent);
    attachments = values.attachments ?? [];
    threading = { inReplyTo: values.inReplyTo, references: values.references };
    answers = values.answers ?? null;
    showAttachments();
    setProblem(null);
  }

  function showAttachments() {
    attachmentList?.remove();
    attachmentList = null;
    if (attachments.length === 0) {
      return;
    }
    attachmentList = h(
      "ul",
      { class: "mm-composer-attachments", "aria-label": "Attachments" },
      attachments.map((attachment) => {
        const name = attachment.name || "Attachment";
        return h(
          "li",
          { class: "mm-composer-attachment" },
          h("span", { class: "mm-composer-attachment-name" }, name),
          h(
            "button",
            {
              type: "button",
              class: "mm-composer-attachment-remove",
              "aria-label": `Remove ${name}`,
              "aria-disabled": sending && "true",
              onClick: () => removeAttachment(attachment),
            },
            "Remove",
          ),
        );
      }),
    );
    messageField.after(attachmentList);
  }

  function removeAttachment(attachment) {
    if (sending) {
      return;
    }
    const position = attachments.indexOf(attachment);
    attachments = attachments.filter((kept) => kept !== attachment);
    showAttachments();
    const removeButtons = attachmentList?.querySelectorAll(".mm-composer-attachment-remove") ?? [];
    if (removeButtons.length > 0) {
      removeButtons[Math.min(position, removeButtons.length - 1)].focus();
    } else {
      fields.body.focus();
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
    (fields.to.value === "" ? fields.to : fields.body).focus();
  }

  function open({ request, username, initial }) {
    let filledBody = false;
    if (!sending) {
      account = { request, username };
      const hasInitialValues = Object.keys(fields).some((name) => (initial[name] ?? "") !== "");
      if (!hasText() || (hasInitialValues && confirm(DISCARD_QUESTION))) {
        fill(initial);
        filledBody = fields.body.value !== "";
      }
    }
    show();
    if (filledBody) {
      fields.body.setSelectionRange(0, 0);
      fields.body.scrollTop = 0;
    }
  }

  function discard() {
    if (sending || (hasText() && !confirm(DISCARD_QUESTION))) {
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
    event.preventDefault();
    discard();
  }

  function setSending(value) {
    sending = value;
    for (const input of Object.values(fields)) {
      input.readOnly = value;
    }
    const removeButtons = attachmentList?.querySelectorAll(".mm-composer-attachment-remove") ?? [];
    for (const button of [sendButton, discardButton, ...removeButtons]) {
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
    const message = {
      to: to.addresses,
      cc: cc.addresses,
      subject: fields.subject.value,
      body: fields.body.value,
      ...threading,
      attachments,
    };
    const answered = answers;
    setProblem(null);
    setSending(true);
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
