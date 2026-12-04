# modestmail

Read first: `README.md` (what this is, configuration, deploying), `docs/plugins.md` (the
plugin API) and `docs/themes.md` (themes and the page's classes).

## Rules

- Plain JavaScript ES modules that the browser loads as they are: no build step, no npm
  dependencies, no `package.json`, no TypeScript. JSDoc on exported functions. Two-space
  indent, double quotes, semicolons.
- The one third-party file is DOMPurify, pinned in `scripts/vendor.json` and fetched by
  `scripts/vendor.py` into `web/vendor/`, which isn't committed. Python scripts use the
  standard library only, pass argument lists, and never use `shell=True`.
- Logic in `config.js`, `keys.js`, `auth.js`, `jmap.js`, `host.js` and `requests.js` doesn't
  touch the DOM or browser globals; it takes what it needs (fetch, storage, the clock, the UI)
  as arguments, so `node --test` can test it. DOM code lives in `app.js`, `palette.js`,
  `email-frame.js`, `dom.js`, `defaults.js`' renderers and `main.js`.
- The core stays small. A feature that can be a plugin is a plugin, written against the same
  `mail` API as everyone else's.
- The class names in `docs/themes.md` are the contract with themes: keep them, and document
  any you add. `core/core.css` is layout only, in `@layer mm-core`; colour, type and lines
  belong to themes. No Shadow DOM.
- The email frame never gets `allow-scripts`, and every email is sanitised before plugins see
  it. Plugins can't skip either.
- The project is generic: no particular person, server, domain or brand in code, comments,
  docs or examples. Use `example.com` and `example.test` addresses.
- Comment only where the code would look wrong without one. Prefer descriptive names.
- Docs describe how things are, not how they came to be.

## Tests

```sh
node --test "tests/unit/*.test.mjs"
for f in $(find web -name '*.js' -not -path 'web/vendor/*'); do node --check "$f" || echo "FAIL $f"; done
```

Unit tests inject fakes for the network, storage and clock; they never touch a server. Name a
test by what it checks.
