// The commands the command bar offers, the core's and the plugins' alike.

import { describeThrown } from "./plugins.js";

/**
 * @typedef {Object} Command
 * @property {string} id  names the command for runCommand; unique among the registered commands
 * @property {string} title  what the command bar shows
 * @property {() => any} run  does the command; it may return a promise
 * @property {() => boolean} [isAvailable]  whether the command can run now; without it, it always can
 */

/**
 * @typedef {Object} Commands
 * @property {(command: Command) => () => void} add  Registers a command and returns the function
 *   that removes it; calling that function again does nothing. Throws a TypeError naming the
 *   problem when the id or the title isn't a string with more than whitespace, run isn't a
 *   function, isAvailable is given and isn't a function, or another registered command has the id.
 * @property {() => Command[]} available  The commands whose isAvailable is missing or returns
 *   true, in the order they were added. An isAvailable that throws counts as unavailable.
 * @property {() => {id: string, title: string}[]} listAvailable  The id and title of each
 *   available command, in the same order.
 * @property {(commands: Command[], query: string) => Command[]} match  The commands whose title
 *   contains every word of the query, whatever their case, in the order given. A query with no
 *   words matches them all.
 * @property {(id: string, reportProblem: (text: string) => void) => boolean} run  Runs the
 *   command with this id and returns true if it is registered and available; otherwise runs
 *   nothing and returns false. When run throws or its promise rejects, reportProblem is told the
 *   command's title and why.
 */

/**
 * Creates an empty list of commands.
 *
 * @returns {Commands}
 */
export function createCommands() {
  const commands = [];

  function add(command) {
    const { id, title, run, isAvailable } = command ?? {};
    if (!isFilledString(id)) {
      throw new TypeError("addCommand needs an id: a string that isn't empty.");
    }
    if (!isFilledString(title)) {
      throw new TypeError("addCommand needs a title: a string that isn't empty.");
    }
    if (typeof run !== "function") {
      throw new TypeError("addCommand needs run: a function.");
    }
    if (isAvailable !== undefined && typeof isAvailable !== "function") {
      throw new TypeError("addCommand's isAvailable must be a function.");
    }
    if (commands.some((registered) => registered.id === id)) {
      throw new TypeError(`addCommand's id "${id}" is already taken by another command.`);
    }
    const added = { id, title, run, isAvailable };
    commands.push(added);
    return () => {
      const index = commands.indexOf(added);
      if (index !== -1) {
        commands.splice(index, 1);
      }
    };
  }

  function available() {
    return commands.filter(isAvailableNow);
  }

  function listAvailable() {
    return available().map(({ id, title }) => ({ id, title }));
  }

  function match(given, query) {
    const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
    return given.filter(({ title }) => {
      const lowerTitle = title.toLowerCase();
      return words.every((word) => lowerTitle.includes(word));
    });
  }

  function run(id, reportProblem) {
    const command = commands.find((registered) => registered.id === id);
    if (command === undefined || !isAvailableNow(command)) {
      return false;
    }
    runReportingFailure(command, reportProblem);
    return true;
  }

  return { add, available, listAvailable, match, run };
}

function isFilledString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function isAvailableNow({ isAvailable }) {
  if (isAvailable === undefined) {
    return true;
  }
  try {
    return isAvailable() === true;
  } catch {
    return false;
  }
}

async function runReportingFailure(command, reportProblem) {
  try {
    await command.run();
  } catch (error) {
    reportProblem(`The command "${command.title}" failed: ${describeThrown(error)}`);
  }
}
