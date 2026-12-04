// The boot sequence: config, themes, sign-in, the JMAP session, then the app and its plugins.
// Until the app starts, and whenever it can't go on, a screen says what is happening.

import { createApp } from "./app.js";
import { createAuth, createProxyAuth, SignInRequired } from "./auth.js";
import { loadConfig } from "./config.js";
import { createCorePlugin } from "./defaults.js";
import { h } from "./dom.js";
import { createHost } from "./host.js";
import { createJmapClient } from "./jmap.js";
import { createKeyDispatcher } from "./keys.js";
import { createPalette } from "./palette.js";

const root = document.getElementById("app");
const apple = /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");
let stopApp = null;

function showScreen({ title, message, label, action }) {
  stopApp?.();
  stopApp = null;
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
  showScreen({
    title: "Couldn't reach the mail server",
    message: error.message,
    label: "Try again",
    action: () => location.reload(),
  });
}

function showRequestRefused() {
  showScreen({
    title: "The mail server refused the request",
    message: "Sign in to the site again, then reload this page.",
    label: "Try again",
    action: () => location.reload(),
  });
}

function signInByHand(auth) {
  auth.signIn().catch(showConnectionProblem);
}

function createOAuth(config) {
  const auth = createAuth({
    config,
    fetch: (...args) => fetch(...args),
    localStorage,
    sessionStorage,
    pageUrl: location.href,
    navigate: (url) => location.assign(url),
    replaceUrl: (url) => history.replaceState(history.state, "", url),
    now: () => Date.now(),
    crypto,
    locks: navigator.locks,
    ui: {
      signInProblem: (message) =>
        showScreen({ title: "Couldn't sign in", message, label: "Sign in", action: () => signInByHand(auth) }),
      signedOut: () =>
        showScreen({
          title: "Signed out",
          message: "You have signed out of modestmail.",
          label: "Sign in",
          action: () => signInByHand(auth),
        }),
    },
  });
  return auth;
}

// The themes' stylesheets, added after core.css in config order. Reloading adds the new
// links before removing the old ones, so the page is never without its theme.
function createThemes(urls) {
  let links = [];

  function add(version) {
    const added = urls.map((href) => {
      const url = new URL(href);
      if (version !== undefined) {
        url.searchParams.set("v", String(version));
      }
      return h("link", { rel: "stylesheet", href: url.href });
    });
    const loaded = added.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve);
          link.addEventListener("error", resolve);
        }),
    );
    document.head.append(...added);
    const previous = links;
    links = added;
    return Promise.all(loaded).then(() => {
      for (const link of previous) {
        link.remove();
      }
    });
  }

  return { load: () => add(), reload: () => add(Date.now()) };
}

async function startApp({ config, auth, jmap, themes }) {
  let app = null;
  let palette = null;
  const host = createHost({
    config,
    jmap,
    corePlugin: createCorePlugin({
      showCommands: () => palette.showCommands(),
      hasThreads: () => app.hasThreads(),
      hasMore: () => app.hasMore(),
      loadMore: () => app.loadMore(),
      selectNext: () => app.selectNext(),
      selectPrevious: () => app.selectPrevious(),
      signOut: auth.mode === "oauth" ? () => signOut() : null,
    }),
    importPlugin: (url) => import(url),
    reloadThemes: () => themes.reload(),
    storage: localStorage,
    h,
    apple,
  });
  const dispatcher = createKeyDispatcher({
    shortcuts: () => host.shortcuts,
    runCommand: (id) => host.runCommand(id),
    isPaletteOpen: () => palette.isOpen(),
    now: () => performance.now(),
    apple,
  });
  app = createApp({ root, host, jmap, config, onFrameKeydown: dispatcher.handleFrameKeydown });
  palette = createPalette({ container: app.element, host });
  host.attach({ app, ui: { ...app.ui, prompt: palette.prompt, choose: palette.choose } });

  stopApp = () => document.removeEventListener("keydown", dispatcher.handleKeydown);

  async function signOut() {
    await host.emit("unload", {});
    await auth.signOut();
  }

  try {
    await host.loadMailboxes();
  } catch (error) {
    if (!(error instanceof SignInRequired)) {
      showConnectionProblem(error);
    }
    return;
  }
  if (!host.mailbox("inbox")) {
    showScreen({
      title: "No Inbox",
      message: "Your mail account has no mailbox with the inbox role, so there is nothing to show.",
      label: "Try again",
      action: () => location.reload(),
    });
    return;
  }

  document.addEventListener("keydown", dispatcher.handleKeydown);
  await host.loadPlugins();
  app.updateCommandsButton();
  const startView = app.startViewId();
  if (startView !== config.startView) {
    app.ui.notify(`config.json's startView "${config.startView}" isn't a view, so the Inbox is shown.`, { kind: "error" });
  }
  await app.showView(startView);
  await host.emit("ready", {});
}

async function boot() {
  let config;
  try {
    config = await loadConfig({
      fetch: (...args) => fetch(...args),
      configUrl: new URL("config.json", location.href).href,
      origin: location.origin,
    });
  } catch (error) {
    showScreen({ title: "modestmail can't start", message: error.message, label: "Try again", action: () => location.reload() });
    return;
  }

  const themes = createThemes(config.themes);
  await themes.load();

  const auth = config.auth === "none" ? createProxyAuth({ ui: { requestRefused: showRequestRefused } }) : createOAuth(config);
  if (auth.mode === "oauth") {
    try {
      if (!(await auth.start())) {
        return;
      }
    } catch (error) {
      showConnectionProblem(error);
      return;
    }
  }

  const jmap = createJmapClient({ server: config.server, fetch: (...args) => fetch(...args), auth });
  try {
    await jmap.connect();
  } catch (error) {
    if (!(error instanceof SignInRequired)) {
      showConnectionProblem(error);
    }
    return;
  }

  try {
    await startApp({ config, auth, jmap, themes });
  } catch (error) {
    if (!(error instanceof SignInRequired)) {
      showConnectionProblem(error);
    }
  }
}

boot();
