// The boot sequence: config, then themes, then the JMAP session, then the app's frame.
// When the page can't start, a screen says why.

import { DEFAULT_THEME, loadConfig } from "./config.js";
import { h } from "./dom.js";
import { fetchSession, RequestRefused } from "./jmap.js";

const root = document.getElementById("app");

function showScreen({ title, message, label, action }) {
  root.replaceChildren(
    h(
      "main",
      { class: "mm-screen" },
      h("h1", {}, title),
      h("p", {}, message),
      h("button", { type: "button", onClick: action }, label),
    ),
  );
}

function showConnectionProblem(error) {
  if (error instanceof RequestRefused) {
    showScreen({
      title: "The mail server refused the request",
      message: "Reload the page, and sign in to the site again if it asks. If this keeps happening, the credentials the site adds for the mail server are wrong or missing.",
      label: "Try again",
      action: () => location.reload(),
    });
    return;
  }
  showScreen({ title: "Couldn't connect to the mail server", message: error.message, label: "Try again", action: () => location.reload() });
}

// The themes' stylesheets, added after core.css in config order.
function loadThemes(urls) {
  const links = urls.map((href) => h("link", { rel: "stylesheet", href }));
  const loaded = links.map(
    (link) =>
      new Promise((resolve) => {
        link.addEventListener("load", resolve);
        link.addEventListener("error", resolve);
      }),
  );
  document.head.append(...links);
  return Promise.all(loaded);
}

function showFrame(session) {
  root.replaceChildren(
    h(
      "div",
      { class: "mm-app" },
      h(
        "header",
        { class: "mm-header" },
        h("h1", { class: "mm-title" }, "modestmail"),
        h("p", { class: "mm-account" }, session.username),
      ),
      h(
        "div",
        { class: "mm-main" },
        h("section", { class: "mm-list-pane", "aria-label": "Threads" }),
        h("section", { class: "mm-reader", "aria-label": "Thread" }),
      ),
    ),
  );
}

async function boot() {
  const configUrl = new URL("config.json", location.href).href;
  let config;
  try {
    config = await loadConfig({ fetch: (...args) => fetch(...args), configUrl });
  } catch (error) {
    await loadThemes([new URL(DEFAULT_THEME, configUrl).href]);
    showScreen({ title: "modestmail can't start", message: error.message, label: "Try again", action: () => location.reload() });
    return;
  }

  await loadThemes(config.themes);

  let session;
  try {
    session = await fetchSession({
      fetch: (...args) => fetch(...args),
      sessionUrl: new URL("/.well-known/jmap", location.origin).href,
    });
  } catch (error) {
    showConnectionProblem(error);
    return;
  }
  showFrame(session);
}

boot();
