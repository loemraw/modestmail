/** The theme used when config.json names none. */
export const DEFAULT_THEME = "themes/default.css";

const PLUGINS_SHAPE_ERROR =
  "config.json: \"plugins\" must be an array of paths, or of objects with a \"module\" path and optional \"options\".";

/**
 * @typedef {Object} PluginEntry
 * @property {string} path  as config.json gives it
 * @property {string} url  absolute
 * @property {Object} options  the plugin's options; {} when config.json gives none
 */

/**
 * @typedef {Object} Config
 * @property {string[]} themes  absolute URLs
 * @property {PluginEntry[]} plugins  in config.json's order
 */

/**
 * Fetches config.json and normalises it. Throws an Error whose message says what went wrong.
 *
 * @param {Object} dependencies
 * @param {typeof fetch} dependencies.fetch
 * @param {string} dependencies.configUrl  the absolute URL of config.json
 * @returns {Promise<Config>}
 */
export async function loadConfig({ fetch, configUrl }) {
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
  return normaliseConfig(raw, { configUrl });
}

/**
 * Checks the types of `themes` and `plugins`, fills in their defaults, and resolves their paths
 * against config.json's URL. Unknown keys are kept as they are.
 *
 * @param {any} raw        config.json's parsed content
 * @param {Object} where
 * @param {string} where.configUrl
 * @returns {Config}
 */
export function normaliseConfig(raw, { configUrl }) {
  if (!isJsonObject(raw)) {
    throw new Error("config.json must hold a JSON object.");
  }

  let themes = [DEFAULT_THEME];
  if (raw.themes !== undefined) {
    if (!Array.isArray(raw.themes) || !raw.themes.every((theme) => typeof theme === "string")) {
      throw new Error("config.json: \"themes\" must be an array of paths (strings).");
    }
    themes = raw.themes;
  }

  let plugins = [];
  if (raw.plugins !== undefined) {
    if (!Array.isArray(raw.plugins)) {
      throw new Error(PLUGINS_SHAPE_ERROR);
    }
    plugins = raw.plugins.map((entry) => normalisePlugin(entry, configUrl));
  }

  return {
    ...raw,
    themes: themes.map((path) => resolvePath(path, "themes", configUrl)),
    plugins,
  };
}

function normalisePlugin(entry, configUrl) {
  if (typeof entry === "string") {
    return { path: entry, url: resolvePath(entry, "plugins", configUrl), options: {} };
  }
  if (!isJsonObject(entry) || typeof entry.module !== "string") {
    throw new Error(PLUGINS_SHAPE_ERROR);
  }
  const options = entry.options === undefined ? {} : entry.options;
  if (!isJsonObject(options)) {
    throw new Error(`config.json: "plugins" has options that aren't an object, for ${JSON.stringify(entry.module)}.`);
  }
  return { path: entry.module, url: resolvePath(entry.module, "plugins", configUrl), options };
}

function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolvePath(path, key, configUrl) {
  try {
    return new URL(path, configUrl).href;
  } catch {
    throw new Error(`config.json: "${key}" has a path that isn't a valid URL: ${JSON.stringify(path)}.`);
  }
}
