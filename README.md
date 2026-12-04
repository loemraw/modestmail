# modestmail

A webmail client for JMAP servers (RFC 8620 and RFC 8621) that runs entirely in the browser
as static files. Its core is deliberately small: it signs you in, lists your threads, shows
the thread you open, and offers every action in a command bar. Everything else, from folders
and search to archiving and keyboard shortcuts, is a plugin: ordinary JavaScript with full
access to the app, listed in a config file. Its look is a theme, a CSS file built on a small
set of variables and documented class names. This version reads mail; writing mail comes
later.

- [docs/plugins.md](docs/plugins.md): writing plugins, and the complete plugin API.
- [docs/themes.md](docs/themes.md): writing themes, their variables and the page's classes.

## Configuration

`config.json` sits next to `index.html`. Every key is optional.

```json
{
  "server": "https://mail.example.com",
  "auth": "oauth",
  "clientId": null,
  "scope": "urn:ietf:params:oauth:scope:mail",
  "themes": ["themes/default.css"],
  "plugins": [
    "plugins/folders.js",
    "plugins/archive.js",
    "plugins/search.js",
    "plugins/remote-images.js",
    "plugins/gmail-keys.js"
  ],
  "startView": "inbox"
}
```

| Key | Default | Meaning |
|---|---|---|
| `server` | the page's origin | The JMAP server. Its session is fetched from `<server>/.well-known/jmap`. A trailing `/` is dropped. |
| `auth` | `"oauth"` | How the page signs in. `"oauth"`: the page signs in with the mail server's own OAuth sign-in page. `"none"`: the page sends no credentials of its own; requests carry the site's cookies, and the Sign out command isn't offered. |
| `clientId` | `null` | The OAuth client id. `null` registers the page with the server's dynamic client registration the first time it signs in. |
| `scope` | `"urn:ietf:params:oauth:scope:mail"` | The OAuth scope, space-separated, sent when registering and when signing in. `null` sends no scope. |
| `themes` | `["themes/default.css"]` | Stylesheets added in order, as paths relative to `config.json`. |
| `plugins` | `[]` | Plugins loaded in order: each a path relative to `config.json`, or `{"src": path, "options": {...}}`. |
| `startView` | `"inbox"` | The view shown first. A plugin's view works too, such as `"mailbox:<id>"` from folders.js. |

Other keys are kept, so plugins can read their own settings through `mail.config`. A key with
the wrong type stops the page with a message naming the key.

Use `"auth": "none"` when the deployment's proxy signs people in and adds the mail server's
credentials to each request.

## Deploying

modestmail is static files: serve the `web/` directory (with `web/vendor/` filled in, see
Development) and put a `config.json` in it.

With `"auth": "oauth"`, the OAuth redirect URI is the page's own URL, its origin and path
without a query. The page registers itself with the server, or uses the `clientId` you
configure. Some servers allow self-registration only for loopback redirect URIs
(`http://127.0.0.1…`), so a page served over https may need an administrator to register the
client, as a public client using PKCE with the page's URL as its redirect URI and the mail
scope, and its id in `clientId`.

The browser must be allowed to call the server from the page. Either:

- serve the page on the mail server's own hostname, with the server's paths (its
  `/.well-known/` paths, its JMAP API and download URLs, and its sign-in pages) routed to the
  server and everything else to the page; or
- have the server allow cross-origin requests from the page's origin.

modestmail works with any server that speaks JMAP for mail and OAuth 2.0 with PKCE, such as
Stalwart.

## Development

Fetch the one third-party file, DOMPurify, pinned by version and checked against its
integrity hash:

```sh
python3 scripts/vendor.py
```

It writes `web/vendor/purify.es.mjs` and its licence, and writes nothing if the download
doesn't match. `scripts/vendor.json` lists what it fetches.

There is no build step: the browser loads `web/` as it is.

### Dev server

The dev server runs the app against a Stalwart in Docker, with a test account and seeded mail:

```sh
python3 dev/stalwart.py up
python3 dev/serve.py
```

Open `http://127.0.0.1:8000` (not `localhost`: Stalwart's public URL is the `127.0.0.1` one)
and sign in as `alice@example.test` with the password `alice-dev-password`.

- `dev/stalwart.py up` starts the server on `127.0.0.1:28080`, sets it up, and seeds an empty
  account from `dev/seed/`. `down` removes it with its data; `reset` is `down` then `up`.
- `dev/serve.py` serves `web/` and `dev/config.json` as `/config.json`, and passes every other
  request to Stalwart, so the page and the server share one origin. `--config` serves another
  config file.
- `dev/oauth_check.py` runs the whole OAuth sign-in against the running pair without a browser,
  printing each step.

## Tests

```sh
node --test "tests/unit/*.test.mjs"
```

The end-to-end tests sign in to a real Stalwart with the seeded mail and use the app in
Chromium. They need Docker, which runs both:

```sh
python3 scripts/vendor.py
python3 tests/e2e/run.py
```

Each run starts a Stalwart of its own and removes it afterwards; `--keep` leaves it running on
`127.0.0.1:28081`. Other arguments go to `unittest`, such as `test_reading` to run one file. A
failing test leaves a screenshot in `tests/e2e/output/`.
