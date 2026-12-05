// The composer: a dialog for writing a plain-text email and sending it.

import { buildEmailCall, buildSubmissionCall, createdId, fetchSendingSetup, NotCreated, parseAddresses } from "./compose.js";
import { h } from "./dom.js";
import { MethodError, RequestRefused, SUBMISSION_CAPABILITY } from "./jmap.js";

const DISCARD_QUESTION = "Discard this message?";
const REFUSED = "The mail server refused the request. Reload the page and sign in again.";

let composer = null;

/**
 * Opens the page's one composer. Closing it with Escape keeps what is written in it.
 *
 * With values in `initial`, the composer is filled with them; if it already holds a written
 * message, it asks first, and keeps that message if the answer is no. With no values, the
 * composer is shown as it is. While a message is being sent, the composer is only shown.
 *
 * @param {Object} options
 * @param {(methodCalls: Array, options?: {using?: string[]}) => Promise<Object>} options.request
 * @param {string} options.username The session's username, which chooses the identity to send from.
 * @param {{to?: string, cc?: string, subject?: string, body?: string}} [options.initial]
 */
export function openComposer({ request, username, initial = {} }) {
  composer ??= createComposer();
  composer.open({ request, username, initial });
}

function createComposer() {
  let account = null;
  let sending = false;
  let problem = null;

  const fields = {
    to: h("input", { name: "to", type: "text", autocomplete: "off" }),
    cc: h("input", { name: "cc", type: "text", autocomplete: "off" }),
    subject: h("input", { name: "subject", type: "text" }),
    body: h("textarea", { name: "body" }),
  };
  const sendButton = h("button", { type: "submit", class: "mm-send" }, "Send");
  const discardButton = h("button", { type: "button", class: "mm-discard", onClick: discard }, "Discard");
  const actions = h("div", { class: "mm-composer-actions" }, sendButton, discardButton);
  const dialog = h(
    "dialog",
    { class: "mm-composer", "aria-label": "New message", onKeydown: sendOnControlEnter },
    h(
      "form",
      { class: "mm-composer-form", onSubmit: submit },
      h("h2", { class: "mm-composer-title" }, "New message"),
      field("To", fields.to),
      field("Cc", fields.cc),
      field("Subject", fields.subject),
      field("Message", fields.body, "mm-composer-message"),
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
    setProblem(null);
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
    if (!sending) {
      account = { request, username };
      const hasInitialValues = Object.keys(fields).some((name) => (initial[name] ?? "") !== "");
      if (!hasText() || (hasInitialValues && confirm(DISCARD_QUESTION))) {
        fill(initial);
      }
    }
    show();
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

  function setSending(value) {
    sending = value;
    for (const input of Object.values(fields)) {
      input.readOnly = value;
    }
    for (const button of [sendButton, discardButton]) {
      if (value) {
        button.setAttribute("aria-disabled", "true");
      } else {
        button.removeAttribute("aria-disabled");
      }
    }
    sendButton.textContent = value ? "Sending…" : "Send";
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
    const message = { to: to.addresses, cc: cc.addresses, subject: fields.subject.value, body: fields.body.value };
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
  }

  return { open };
}
