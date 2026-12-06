# modestmail

A webmail client for one person and one mail account on a Stalwart server. It runs entirely
in the browser as static files and talks to the server only over JMAP; it has no server of
its own.

- **One person, one account.** It connects to one account and shows that account's own mail.
- **JMAP, made for Stalwart.** Everything it does, from reading mail to keeping plugins'
  data, is a JMAP request to the mail server. It uses only JMAP's standards and the IETF
  drafts under [Where data lives](#where-data-lives), never Stalwart's own API.
- **A small core.** The core does the basics of a mailbox: it connects to your account,
  lists the Inbox's threads, shows the thread you open, keeps both up to date as mail arrives
  and changes, writes new mail, replies and forwards, marks threads read or unread, moves them
  to Trash, and offers every action in a command bar.
- **Private by default.** An email can't run scripts, and can't load anything from the web
  (which would tell its sender you opened it) until you choose Load remote content for it.
  Its own images, those it attaches for its body and those its body points to, show in place
  from the start; only images from the web wait for Load remote content.
- **Everything else is a plugin.** Folders, search, archiving, keyboard shortcuts in the style
  you like, and smarter features are plugins: ordinary JavaScript modules listed in
  `config.json`, written against the same API the core's own defaults use. A plugin can add
  commands, shortcuts and views, replace how rows, headers and attachments are drawn, change
  an email before it's shown, call any JMAP method and keep data of its own. Plugins aren't
  sandboxed, so install only plugins you trust. No plugin can let an email run scripts or see
  an email before it's sanitised.
- **Its look is a theme:** a CSS file built on a small set of variables and documented class
  names.

## Where data lives

Whatever a plugin remembers is kept in the mail account, so it follows you to every device.
Only what belongs to one browser stays in that browser.

| What | Where | On every device |
|---|---|---|
| The deployment's settings, and each plugin's options | `config.json`, beside the page | yes, read-only |
| Data about one email or folder, such as a snooze time, a note or a receipt's total | the object's `privateMetadata`, in the plugin's namespace ([JMAP Object Metadata](https://datatracker.ietf.org/doc/draft-ietf-jmap-metadata/)) | yes |
| Tags that other mail apps should see too | keywords on the email (RFC 8621), which IMAP apps show as flags | yes |
| A plugin's own data, such as settings changed in the app, lists or saved searches | a JSON file per plugin in the account's file storage, in a `.modestmail` folder ([JMAP File Storage](https://datatracker.ietf.org/doc/draft-ietf-jmap-filenode/)) | yes |
| Things that belong to one browser, such as the last view or a cache | `localStorage` | no |

A change to metadata or to a file changes the account's state like any other change, so push
tells every open page about it, and `Email/query` can find emails by their metadata.

`config.json` is a plain file served with the page, so anyone who can load the page can read
it: it never holds secrets. A plugin that needs a secret, such as an API key, keeps it in its
file in the account, which only the account can read.

Removing a plugin leaves its data in the account, where adding the plugin back finds it
again. Metadata is deleted with its email or folder.

## Configuration

`config.json` sits next to `index.html`. Every key is optional.

```json
{
  "themes": ["themes/default.css"],
  "plugins": [
    "plugins/hello.js",
    { "module": "plugins/greeting.js", "options": { "greeting": "Good morning" } }
  ]
}
```

| Key | Default | Meaning |
|---|---|---|
| `themes` | `["themes/default.css"]` | Stylesheets added in order, as paths relative to `config.json`. |
| `plugins` | `[]` | Plugins started in order. Each is a path relative to `config.json`, or an object with that path under `module` and the plugin's options under `options`. |

Keys modestmail doesn't know are ignored. A key with the wrong type stops the page with a
message naming the key.

Plugins start in order once the page has connected to the mail server, before the Inbox shows.
A plugin that doesn't start is named in a notice, and the others start all the same.
[docs/plugins.md](docs/plugins.md) says how to write one.

modestmail comes with plugins in `web/plugins/`, listed in `config.json` like any other:
`plugins/vim/vim.js` moves around the list and threads with vim's keys, as
[docs/vim.md](docs/vim.md) describes.

## Deploying

modestmail is static files: serve the `web/` directory with a `config.json` in it. modestmail
doesn't sign anyone in. It finds the server's JMAP session at `/.well-known/jmap` on the page's
own origin and sends its requests there with the site's cookies, so it needs a proxy in front:

- The proxy serves the page and Stalwart on one hostname. It passes `/.well-known/jmap` and
  `/jmap/` to Stalwart and serves everything else from `web/`.
- The proxy passes on Stalwart's event stream, the long-lived response at the session's
  `eventSourceUrl` (under `/jmap/`), as it arrives, without buffering it, so the page hears of
  changes as they happen.
- The proxy signs people in before they reach the page, and adds the mail account's
  credentials to every request it passes to Stalwart, for example `Authorization: Basic` with
  an app password.
- The proxy leaves Stalwart's `WWW-Authenticate` headers out of its answers. Otherwise, when
  the credentials it adds are wrong, the browser asks the person for a password, which can't
  help.
- Stalwart's public URL is the page's origin, so the URLs in its JMAP session lead back
  through the proxy.

## Development

There is no build step: the browser loads `web/` as it is.

`web/vendor/` holds DOMPurify, pinned in `scripts/vendor.json`. To update it, change the version,
tarball and integrity there and run `python3 scripts/vendor.py`. CI checks that the committed
files match.

The dev server runs the page against a Stalwart in Docker, with a test account and seeded
mail:

```sh
python3 dev/stalwart.py up
python3 dev/serve.py
```

- `dev/stalwart.py up` starts Stalwart on `127.0.0.1:28080`, sets it up with the account
  `alice@example.test` (password `alice-dev-password`), and imports the mail in `dev/seed/`
  into the account if it's empty. `down` removes the server with its data, `reset` is `down`
  then `up`, and `seed` imports the seed mail even if the account already has mail.
- `dev/serve.py` serves `web/` at `http://127.0.0.1:8000`, with `dev/config.json` as
  `/config.json`, and passes every other request to Stalwart (but not WebSockets), so the page
  and the server share one origin. Like the proxy in a deployment, it adds the dev account's
  credentials to each of those requests and leaves `WWW-Authenticate` out of Stalwart's
  answers. `--config` serves another config file.

Use `http://127.0.0.1:8000`, not `localhost`: it's the address Stalwart gives as its own.

## Tests

```sh
node --test "tests/unit/*.test.mjs"
```

The end-to-end tests run the page in Chromium against a real Stalwart with the seeded mail,
through `dev/serve.py`. They need Docker, which runs both:

```sh
python3 tests/e2e/run.py
```

Each run starts a Stalwart of its own and removes it afterwards; `--keep` leaves it running on
`127.0.0.1:28081`. Other arguments go to `unittest`, such as `test_starting` to run one file. A
failing test leaves a screenshot in `tests/e2e/output/`.

GitHub Actions checks `web/vendor/` against the pinned release, and runs the unit tests, a
syntax check of every script and the end-to-end tests, on every pull request and every push to
`main`. When the end-to-end tests fail, the run keeps `tests/e2e/output/` as an artifact named
`e2e-output`.
