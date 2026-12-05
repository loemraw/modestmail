# Plugins

A plugin is a JavaScript module that `config.json` lists under `plugins`. Its default export is
a function that sets the plugin up.

## Listing plugins

```json
{
  "plugins": [
    "plugins/hello.js",
    { "module": "plugins/greeting.js", "options": { "greeting": "Good morning" } }
  ]
}
```

An entry is either the module's path, or an object with the path under `module` and the
plugin's options under `options`. Paths are relative to `config.json`, as for themes. A plugin
listed without options gets `{}`. Anyone who can load the page can read `config.json`, so
options never hold secrets.

## Writing a plugin

A plugin is an ES module whose default export is a function. The page calls it with two
arguments, and it may be async:

```js
export default function setUp(modestmail, options) {}
```

- `modestmail` is what the page offers the plugin. Each plugin gets an object of its own.
- `options` is the plugin's options from `config.json`.

### What `modestmail` offers

| Property | What it is |
|---|---|
| `account.username` | The name of the account the page is connected to, such as `alice@example.test`, or `""` if the server doesn't give one. |

## When plugins start

Once the page has connected to the mail server and shows the app, it starts loading every
plugin's module at once. It then calls the plugins' functions one at a time, in the order
`config.json` lists them, each after the one before has finished. The Inbox shows once every
plugin has started or been given up on, so keep setup quick.

A module gets 10 seconds to load, counted from when the page starts loading the plugins. A
function gets 10 seconds to finish, counted from when the page calls it. When either runs
out, the page goes on without that plugin. A function that is still running isn't stopped,
but the page no longer waits for it.

## A plugin that doesn't start

A plugin doesn't start if its module can't be loaded in time, if the module doesn't export a
function as its default, or if its function throws, rejects or doesn't finish in time. The
page shows a notice naming the plugin and saying why the moment it knows:

- A module that can't be loaded, has no default function or runs out of time is named straight
  away, even while an earlier plugin's function is still running. The page skips that plugin
  when its turn comes.
- A function that fails or runs out of time is named when that happens.

Either way, the page goes on with the other plugins and the Inbox:

> The plugin plugins/hello.js didn't start: it took longer than 10 seconds to start

The notice stays until it's dismissed.

## Trust

Plugins aren't sandboxed: a plugin runs in the page, with everything the page can do. Install
only plugins you trust.

## Example

```js
// plugins/greeting.js
export default function greet(modestmail, options) {
  const greeting = options.greeting ?? "Hello";
  console.log(`${greeting}, ${modestmail.account.username}.`);
}
```

Listed as in the example above, it logs "Good morning, alice@example.test." when the page
starts.
