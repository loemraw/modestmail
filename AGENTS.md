# modestmail

Read first: `README.md` (what this is, configuration, development) and `docs/themes.md`
(themes and the page's classes).

## Rules

- Each pull request does one thing.
- Plain JavaScript ES modules that the browser loads as they are: no build step, no npm
  dependencies, no `package.json`, no TypeScript. JSDoc on exported functions. Two-space
  indent, double quotes, semicolons.
- No third-party code in the page except DOMPurify, which sanitises emails. Python scripts use
  the standard library only (the end-to-end tests also use Playwright, inside their Docker
  image), pass argument lists, and never use `shell=True`.
- Logic that doesn't need the page, such as `config.js` and `jmap.js`, doesn't touch the DOM
  or browser globals: it takes what it needs (fetch, storage, the clock) as arguments, so
  `node --test` can test it. DOM code lives in its own modules, such as `main.js`, `dom.js` and
  `email-frame.js`.
- The core stays small. A feature that can be a plugin is a plugin, written against the same
  API as everyone else's.
- The class names in `docs/themes.md` are the contract with themes: keep them, and document
  any you add. `core/core.css` is layout only, in `@layer mm-core`; colour, type and lines
  belong to themes. No Shadow DOM.
- Emails are shown in a frame that never gets `allow-scripts`, and every email is sanitised
  before plugins see it. Plugins can't skip either.
- modestmail is made for Stalwart. The client talks to it only over JMAP, using only JMAP's
  standards and IETF drafts, never Stalwart's own API. Dev tools may use Stalwart's admin API
  to set up a server.
- The project is generic: no particular person, deployment or domain in code, comments, docs
  or examples. Use `example.com` and `example.test` addresses.
- Comment only where the code would look wrong without one. Prefer descriptive names.
- Docs describe how things are, not how they came to be.

## Tests

```sh
node --test "tests/unit/*.test.mjs"
for f in $(find web -name '*.js'); do node --check "$f" || echo "FAIL $f"; done
python3 -m unittest discover -s tests/explore -p 'test_*.py'
```

```sh
python3 tests/e2e/run.py
```

Unit tests inject fakes for the network, storage and clock; they never touch a server.
End-to-end tests run the page in Chromium against a Stalwart of their own, both in Docker.
Name a test by what it checks.

`tests/explore/explore.py` lets a person or an agent use the app one step at a time from the
shell and measures the JavaScript the session ran; see `docs/exploring.md`.
