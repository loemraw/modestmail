/** The scope that grants access to mail over JMAP (RFC 9404's OAuth scope for JMAP mail). */
export const MAIL_SCOPE = "urn:ietf:params:oauth:scope:mail";

/**
 * @typedef {Object} PluginEntry
 * @property {string} src      the plugin's absolute URL
 * @property {Object} options  passed to the plugin's factory
 * @property {string} name     the file's name without its extension, made unique
 */

/**
 * @typedef {Object} Config
 * @property {string} server
 * @property {string|null} clientId
 * @property {string|null} scope     space-separated; null sends no scope
 * @property {string[]} themes        absolute URLs
 * @property {PluginEntry[]} plugins
 * @property {string} startView
 * @property {"oauth"|"none"} auth  "none": a proxy in front of the server signs people in
 */

/**
 * Fetches config.json and normalises it. Throws an Error whose message says what went wrong.
 *
 * @param {Object} dependencies
 * @param {typeof fetch} dependencies.fetch
 * @param {string} dependencies.configUrl  the absolute URL of config.json
 * @param {string} dependencies.origin     the page's origin, the default server
 * @returns {Promise<Config>}
 */
export async function loadConfig({ fetch, configUrl, origin }) {
  let response;
  try {
    response = await fetch(configUrl, { cache: "no-cache" });
  } catch (error) {
    throw new Error(`Couldn't fetch ${configUrl}: ${error.message}`);
  }
  if (!response.ok) {
    throw new Error(`Couldn't fetch ${configUrl}: HTTP ${response.status}.`);
  }
  let raw;
  try {
    raw = await response.json();
  } catch (error) {
    throw new Error(`config.json isn't valid JSON: ${error.message}`);
  }
  return normaliseConfig(raw, { configUrl, origin });
}

/**
 * Checks the types of the known keys, fills in defaults, and resolves theme and plugin paths
 * against config.json's URL. Unknown keys are kept as they are.
 *
 * @param {any} raw        config.json's parsed content
 * @param {Object} where
 * @param {string} where.configUrl
 * @param {string} where.origin
 * @returns {Config}
 */
export function normaliseConfig(raw, { configUrl, origin }) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("config.json must hold a JSON object.");
  }

  const server = optional(raw, "server", "string", "a string") ?? origin;
  const clientId = optional(raw, "clientId", "string", "a string or null") ?? null;
  // An explicit null means no scope at all; leaving the key out means the mail scope.
  const scope = raw.scope === null ? null : (optional(raw, "scope", "string", "a string or null") ?? MAIL_SCOPE);
  const startView = optional(raw, "startView", "string", "a string") ?? "inbox";
  const auth = optional(raw, "auth", "string", '"oauth" or "none"') ?? "oauth";
  if (auth !== "oauth" && auth !== "none") {
    throw new Error('config.json: "auth" must be "oauth" or "none".');
  }

  let themes = ["themes/default.css"];
  if (raw.themes !== undefined) {
    if (!Array.isArray(raw.themes) || !raw.themes.every((theme) => typeof theme === "string")) {
      throw new Error('config.json: "themes" must be an array of paths (strings).');
    }
    themes = raw.themes;
  }

  let plugins = [];
  if (raw.plugins !== undefined) {
    if (!Array.isArray(raw.plugins)) {
      throw new Error('config.json: "plugins" must be an array.');
    }
    plugins = raw.plugins;
  }

  return {
    ...raw,
    server: server.replace(/\/+$/, ""),
    clientId,
    scope,
    themes: themes.map((path) => new URL(path, configUrl).href),
    plugins: normalisePlugins(plugins, configUrl),
    startView,
    auth,
  };
}

// Returns the value of `key`, or undefined when it is absent or null.
function optional(raw, key, type, expected) {
  const value = raw[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== type) {
    throw new Error(`config.json: "${key}" must be ${expected}.`);
  }
  return value;
}

function normalisePlugins(entries, configUrl) {
  const taken = new Set();
  return entries.map((entry, index) => {
    const key = `plugins[${index}]`;
    let path;
    let options = {};
    if (typeof entry === "string") {
      path = entry;
    } else if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      if (typeof entry.src !== "string") {
        throw new Error(`config.json: "${key}.src" must be a path (a string).`);
      }
      path = entry.src;
      if (entry.options !== undefined) {
        if (entry.options === null || typeof entry.options !== "object" || Array.isArray(entry.options)) {
          throw new Error(`config.json: "${key}.options" must be an object.`);
        }
        options = entry.options;
      }
    } else {
      throw new Error(`config.json: "${key}" must be a path or {"src": path, "options": {...}}.`);
    }

    const src = new URL(path, configUrl).href;
    const name = uniqueName(baseName(src), taken);
    taken.add(name);
    return { src, options, name };
  });
}

function baseName(url) {
  const file = new URL(url).pathname.split("/").pop();
  const dot = file.lastIndexOf(".");
  return dot > 0 ? file.slice(0, dot) : file;
}

function uniqueName(name, taken) {
  if (!taken.has(name)) {
    return name;
  }
  let number = 2;
  while (taken.has(`${name}-${number}`)) {
    number += 1;
  }
  return `${name}-${number}`;
}
