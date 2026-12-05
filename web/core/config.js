/** The theme used when config.json names none. */
export const DEFAULT_THEME = "themes/default.css";

/**
 * @typedef {Object} Config
 * @property {string[]} themes  absolute URLs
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
 * Checks the type of `themes`, fills in its default, and resolves its paths against
 * config.json's URL. Unknown keys are kept as they are.
 *
 * @param {any} raw        config.json's parsed content
 * @param {Object} where
 * @param {string} where.configUrl
 * @returns {Config}
 */
export function normaliseConfig(raw, { configUrl }) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("config.json must hold a JSON object.");
  }

  let themes = [DEFAULT_THEME];
  if (raw.themes !== undefined) {
    if (!Array.isArray(raw.themes) || !raw.themes.every((theme) => typeof theme === "string")) {
      throw new Error("config.json: \"themes\" must be an array of paths (strings).");
    }
    themes = raw.themes;
  }

  return { ...raw, themes: themes.map((path) => resolveThemePath(path, configUrl)) };
}

function resolveThemePath(path, configUrl) {
  try {
    return new URL(path, configUrl).href;
  } catch {
    throw new Error(`config.json: "themes" has a path that isn't a valid URL: ${JSON.stringify(path)}.`);
  }
}
