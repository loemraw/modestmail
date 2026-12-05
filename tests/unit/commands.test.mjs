import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommands } from "../../web/core/commands.js";

const run = () => {};
const titles = (commands) => commands.map(({ title }) => title);

// An id made from a title: "Go to Inbox" is "test.go-to-inbox".
const idOf = (title) => `test.${title.toLowerCase().replaceAll(" ", "-")}`;

// A command with this title, an id made from it, and run and isAvailable if given.
const command = (title, rest = {}) => ({ id: idOf(title), title, run, ...rest });

// A list of commands with these titles, added in order.
function commandsTitled(...given) {
  const commands = createCommands();
  for (const title of given) {
    commands.add(command(title));
  }
  return commands;
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("add refuses an id that is missing, not a string, or only whitespace", () => {
  const commands = createCommands();
  for (const id of [undefined, null, 42, "", "  "]) {
    assert.throws(() => commands.add({ id, title: "Say hello", run }), {
      name: "TypeError",
      message: "addCommand needs an id: a string that isn't empty.",
    });
  }
  assert.throws(() => commands.add(), { name: "TypeError", message: "addCommand needs an id: a string that isn't empty." });
  assert.deepEqual(commands.available(), []);
});

test("add refuses an id another command has, and accepts it again once that command is removed", () => {
  const commands = createCommands();
  const removeFirst = commands.add({ id: "hello.say-hello", title: "Say hello", run });

  assert.throws(() => commands.add({ id: "hello.say-hello", title: "Say hello again", run }), {
    name: "TypeError",
    message: 'addCommand\'s id "hello.say-hello" is already taken by another command.',
  });
  assert.deepEqual(titles(commands.available()), ["Say hello"]);

  removeFirst();
  commands.add({ id: "hello.say-hello", title: "Say hello again", run });
  assert.deepEqual(titles(commands.available()), ["Say hello again"]);
});

test("add refuses a title that is missing, not a string, or only whitespace", () => {
  const commands = createCommands();
  for (const title of [undefined, null, 42, "", "   \t\n"]) {
    assert.throws(() => commands.add({ id: "test.untitled", title, run }), {
      name: "TypeError",
      message: "addCommand needs a title: a string that isn't empty.",
    });
  }
  assert.deepEqual(commands.available(), []);
});

test("add refuses a run that isn't a function", () => {
  const commands = createCommands();
  for (const value of [undefined, null, "run", {}]) {
    assert.throws(() => commands.add({ ...command("Say hello"), run: value }), {
      name: "TypeError",
      message: "addCommand needs run: a function.",
    });
  }
  assert.deepEqual(commands.available(), []);
});

test("add refuses an isAvailable that is given and isn't a function", () => {
  const commands = createCommands();
  for (const value of [null, true, "always"]) {
    assert.throws(() => commands.add(command("Say hello", { isAvailable: value })), {
      name: "TypeError",
      message: "addCommand's isAvailable must be a function.",
    });
  }
  assert.deepEqual(commands.available(), []);
});

test("the function add returns removes its command, and calling it again does nothing", () => {
  const commands = createCommands();
  commands.add(command("First"));
  const removeSecond = commands.add(command("Second"));
  commands.add(command("Third"));

  removeSecond();
  assert.deepEqual(titles(commands.available()), ["First", "Third"]);
  removeSecond();
  assert.deepEqual(titles(commands.available()), ["First", "Third"]);
});

test("a remove function called again leaves a later command with the same id alone", () => {
  const commands = createCommands();
  const removeFirst = commands.add({ id: "hello.say-hello", title: "Say hello", run });
  removeFirst();
  commands.add({ id: "hello.say-hello", title: "Say hello again", run });

  removeFirst();

  assert.deepEqual(commands.listAvailable(), [{ id: "hello.say-hello", title: "Say hello again" }]);
});

test("available lists the commands in the order they were added", () => {
  const commands = commandsTitled("New message", "Go to Inbox", "Say hello");

  assert.deepEqual(titles(commands.available()), ["New message", "Go to Inbox", "Say hello"]);
});

test("a command is available only while its isAvailable returns true", () => {
  const commands = createCommands();
  let threadOpen = false;
  commands.add(command("Always"));
  commands.add(command("Go to Inbox", { isAvailable: () => threadOpen }));
  commands.add(command("Never", { isAvailable: () => false }));

  assert.deepEqual(titles(commands.available()), ["Always"]);
  threadOpen = true;
  assert.deepEqual(titles(commands.available()), ["Always", "Go to Inbox"]);
});

test("an isAvailable that returns a value other than true, however truthy, counts as unavailable", () => {
  const commands = createCommands();
  commands.add(command("One", { isAvailable: () => 1 }));
  commands.add(command("Yes", { isAvailable: () => "yes" }));
  commands.add(command("Object", { isAvailable: () => ({}) }));
  commands.add(command("True", { isAvailable: () => true }));

  assert.deepEqual(titles(commands.available()), ["True"]);
  assert.equal(commands.run("test.one", () => {}), false);
});

test("a command whose isAvailable throws isn't available, and the others still are", () => {
  const commands = createCommands();
  commands.add(command("Before"));
  commands.add(
    command("Broken", {
      isAvailable: () => {
        throw new Error("Not today.");
      },
    }),
  );
  commands.add(command("After"));

  assert.deepEqual(titles(commands.available()), ["Before", "After"]);
});

test("available gives each command's id, title and run", () => {
  const commands = createCommands();
  const sayHello = () => "Hello";
  commands.add({ id: "hello.say-hello", title: "Say hello", run: sayHello });

  const [available] = commands.available();
  assert.equal(available.id, "hello.say-hello");
  assert.equal(available.title, "Say hello");
  assert.equal(available.run, sayHello);
});

test("listAvailable gives the id and title of each available command, in order", () => {
  const commands = createCommands();
  commands.add(command("New message"));
  commands.add(command("Go to Inbox", { isAvailable: () => false }));
  commands.add({ id: "hello.say-hello", title: "Say hello", run, isAvailable: () => true });

  assert.deepEqual(commands.listAvailable(), [
    { id: "test.new-message", title: "New message" },
    { id: "hello.say-hello", title: "Say hello" },
  ]);
});

test("run runs the available command with the id and returns true", async () => {
  const commands = createCommands();
  const ran = [];
  commands.add(command("New message", { run: () => ran.push("New message") }));
  commands.add(command("Go to Inbox", { run: () => ran.push("Go to Inbox") }));
  const problems = [];

  assert.equal(commands.run("test.go-to-inbox", (text) => problems.push(text)), true);
  assert.deepEqual(ran, ["Go to Inbox"]);
  await nextTurn();
  assert.deepEqual(problems, []);
});

test("run returns false and runs nothing for an id that is unknown, removed or unavailable", () => {
  const commands = createCommands();
  const ran = [];
  const remove = commands.add(command("Removed", { run: () => ran.push("Removed") }));
  remove();
  commands.add(command("Unavailable", { run: () => ran.push("Unavailable"), isAvailable: () => false }));
  commands.add(
    command("Broken", {
      run: () => ran.push("Broken"),
      isAvailable: () => {
        throw new Error("Not today.");
      },
    }),
  );
  const reportProblem = () => assert.fail("nothing should be reported");

  for (const id of ["test.nothing", "test.removed", "test.unavailable", "test.broken"]) {
    assert.equal(commands.run(id, reportProblem), false, id);
  }
  assert.deepEqual(ran, []);
});

test("a command that throws or rejects is reported with its title and why", async () => {
  const commands = createCommands();
  commands.add(
    command("Fail at once", {
      run: () => {
        throw new Error("No greeting configured.");
      },
    }),
  );
  commands.add(
    command("Fail later", {
      run: async () => {
        throw new RangeError("");
      },
    }),
  );
  const problems = [];

  assert.equal(commands.run("test.fail-at-once", (text) => problems.push(text)), true);
  assert.equal(commands.run("test.fail-later", (text) => problems.push(text)), true);
  await nextTurn();

  assert.deepEqual(problems, [
    'The command "Fail at once" failed: No greeting configured.',
    'The command "Fail later" failed: RangeError',
  ]);
});

test("match keeps the commands whose title contains every word of the query", () => {
  const commands = commandsTitled("New message", "Go to Inbox", "Mark as read", "Move to Inbox");

  assert.deepEqual(titles(commands.match(commands.available(), "inb")), ["Go to Inbox", "Move to Inbox"]);
  assert.deepEqual(titles(commands.match(commands.available(), "to inb")), ["Go to Inbox", "Move to Inbox"]);
  assert.deepEqual(titles(commands.match(commands.available(), "inb go")), ["Go to Inbox"]);
  assert.deepEqual(titles(commands.match(commands.available(), "go read")), []);
});

test("match ignores case in the query and the titles", () => {
  const commands = commandsTitled("New message", "Go to Inbox");

  assert.deepEqual(titles(commands.match(commands.available(), "INBOX")), ["Go to Inbox"]);
  assert.deepEqual(titles(commands.match(commands.available(), "nEw MeSs")), ["New message"]);
});

test("match keeps the order it is given", () => {
  const commands = commandsTitled("Go to Inbox", "Move to Inbox", "New message");
  const reversed = [...commands.available()].reverse();

  assert.deepEqual(titles(commands.match(reversed, "to")), ["Move to Inbox", "Go to Inbox"]);
});

test("an empty query matches every command", () => {
  const commands = commandsTitled("New message", "Go to Inbox");

  assert.deepEqual(titles(commands.match(commands.available(), "")), ["New message", "Go to Inbox"]);
  assert.deepEqual(titles(commands.match(commands.available(), "  \t ")), ["New message", "Go to Inbox"]);
});

test("whitespace before, after and between the words of a query is ignored", () => {
  const commands = commandsTitled("New message", "Go to Inbox");

  assert.deepEqual(titles(commands.match(commands.available(), "  go \t  inbox  ")), ["Go to Inbox"]);
});
