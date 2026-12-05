// Starting the plugins config.json lists.

/**
 * How long a plugin's import may take from when the imports start, and its setup from its own
 * start, before the page goes on without it.
 */
export const PLUGIN_TIME_LIMIT_MS = 10_000;

const TOOK_TOO_LONG = `it took longer than ${PLUGIN_TIME_LIMIT_MS / 1000} seconds to start`;
const TIMED_OUT = Symbol("timed out");

/**
 * @typedef {Object} PluginProblem
 * @property {string} path  the plugin's path, as config.json gives it
 * @property {string} message  why it didn't start
 */

/**
 * Imports every plugin at once, then calls each module's default export with the plugin's own
 * API object and its options, one after another in config order. Each import races
 * `wait(PLUGIN_TIME_LIMIT_MS)` from the start, and each setup from its own start; a plugin that
 * runs out of time isn't waited for again. Each plugin that doesn't start is reported as soon as
 * that's known, whatever its turn, and doesn't stop the others. A plugin whose import failed
 * isn't set up.
 *
 * @param {import("./config.js").PluginEntry[]} plugins
 * @param {Object} dependencies
 * @param {(url: string) => Promise<Object>} dependencies.importModule  resolves to the module's
 *   namespace
 * @param {(plugin: import("./config.js").PluginEntry) => Object} dependencies.createApi  a new API
 *   object for one plugin
 * @param {(problem: PluginProblem) => void} dependencies.reportProblem  called once for each plugin
 *   that doesn't start
 * @param {(ms: number) => Promise<void>} dependencies.wait  resolves after ms milliseconds
 * @returns {Promise<void>}  resolves once every plugin has started or been reported
 */
export async function startPlugins(plugins, { importModule, createApi, reportProblem, wait }) {
  const imports = plugins.map(async (plugin) => {
    const imported = await importPlugin(plugin, { importModule, wait });
    if ("problem" in imported) {
      reportProblem({ path: plugin.path, message: imported.problem });
    }
    return imported;
  });
  for (const [index, plugin] of plugins.entries()) {
    const imported = await imports[index];
    if ("problem" in imported) {
      continue;
    }
    const problem = await setUpPlugin(plugin, imported.setUp, { createApi, wait });
    if (problem !== undefined) {
      reportProblem({ path: plugin.path, message: problem });
    }
  }
}

/**
 * The words a notice uses for a plugin that didn't start.
 *
 * @param {PluginProblem} problem
 * @returns {string}
 */
export function pluginProblem({ path, message }) {
  return `The plugin ${path} didn't start: ${message}`;
}

/**
 * Words for a thrown value: an Error's message, or its name when it has no message; else the
 * value's message property when that is a string; else the value as a string. A value with no
 * string form is described as such.
 *
 * @param {any} thrown
 * @returns {string}
 */
export function describeThrown(thrown) {
  try {
    if (thrown instanceof Error) {
      return String(thrown.message || thrown.name);
    }
    if (typeof thrown?.message === "string") {
      return thrown.message;
    }
    return String(thrown);
  } catch {
    return "it failed with a value that can't be shown";
  }
}

// Resolves to { setUp }, the module's default export, or to { problem } saying why the plugin
// can't start.
async function importPlugin(plugin, { importModule, wait }) {
  try {
    const imported = await withinTimeLimit(settle(() => importModule(plugin.url)), wait);
    if (imported === TIMED_OUT) {
      return { problem: TOOK_TOO_LONG };
    }
    if ("error" in imported) {
      return { problem: describeThrown(imported.error) };
    }
    const setUp = imported.value.default;
    if (typeof setUp !== "function") {
      return { problem: "it doesn't export a function as its default" };
    }
    return { setUp };
  } catch (error) {
    return { problem: describeThrown(error) };
  }
}

// Resolves to why the setup failed, or to undefined once it has finished.
async function setUpPlugin(plugin, setUp, { createApi, wait }) {
  try {
    const outcome = await withinTimeLimit(settle(() => setUp(createApi(plugin), plugin.options)), wait);
    if (outcome === TIMED_OUT) {
      return TOOK_TOO_LONG;
    }
    return "error" in outcome ? describeThrown(outcome.error) : undefined;
  } catch (error) {
    return describeThrown(error);
  }
}

// Resolves to { value } or { error }, a synchronous throw included.
function settle(start) {
  return (async () => start())().then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
}

function withinTimeLimit(settling, wait) {
  return Promise.race([settling, wait(PLUGIN_TIME_LIMIT_MS).then(() => TIMED_OUT)]);
}
