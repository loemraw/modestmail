# Themes

A theme is a CSS file. modestmail's own stylesheet, `core/core.css`, only lays the app out:
where the panes go, how they scroll, and what is hidden when. Everything you see, colour, type,
spacing and lines, comes from the themes.

## How themes load

`config.json` lists the themes under `themes`, as paths relative to `config.json`. The default
is `["themes/default.css"]`. The page adds them after `core/core.css`, in the order listed, so
a later theme overrides an earlier one. When the page can't use `config.json`, it shows its
screen with the default theme.

```json
{ "themes": ["themes/default.css", "themes/my-colours.css"] }
```

The page declares two cascade layers, `@layer mm-core, mm-theme;`:

- `core/core.css` is entirely in `mm-core`.
- The default theme is entirely in `mm-theme`.
- Rules outside any layer beat both, whatever their specificity.

So a theme can write plain, unlayered rules and win over the default theme without fighting
its selectors. Put your theme in `@layer mm-theme` instead if you want it to sit beside the
default theme by the usual rules of specificity and order.

The layout's hiding rules are marked `!important`. An important rule in an earlier layer beats
every rule in a later one, so no theme can show what the layout hides, such as the list on a
narrow screen while a thread is open.

## The default theme's variables

The default theme keeps its fonts, sizes, spaces, colours and most of its lines in variables on
`:root`, so a theme can restyle the app by setting them. Colours are written as `light-dark(light, dark)` and follow the person's light or
dark setting.

### Type

| Variable | For |
|---|---|
| `--font` | The one family for all text, plain-text emails included. |
| `--font-mono` | Code. |
| `--base-size` | The root font size, as a percentage. |
| `--leading` | Line height. |
| `--text-small` | The account's name in the header, a row's count, date and preview, an email's address, date and recipients in the reader, and an attachment's size. |
| `--text-body` | Body text. |
| `--text-h3`, `--text-h2`, `--text-h1` | Heading sizes: the header's title, the list's title and the composer's title use `--text-h3`, the open thread's subject `--text-h2`, the screens before the app `--text-h1`. `--text-h2` and `--text-h1` come down a step below 40rem. |

### Space and size

| Variable | For |
|---|---|
| `--unit` | The step every space is a multiple of. |
| `--space-1` … `--space-6` | Spaces of 1, 2, 4, 6, 8 and 12 units. |
| `--measure` | The longest a line of running text gets. |
| `--page-width` | The widest the screens before the app get. |
| `--name-width` | The first column of a row of named values; defined for themes, unused by default. |
| `--touch` | The smallest anything pressed with a finger gets, such as a button. |

### Colour

| Variable | For |
|---|---|
| `--page` | What everything sits on, plain-text emails included. |
| `--text` | Words, in plain-text emails too, and the lines that matter. |
| `--muted` | Words that support other words: the account's name in the header, a read thread's sender and subject, a row's count, date and preview, the empty Inbox's message and the limit note, an email's address, date and recipients, an attachment's size, the note on a truncated email, the reader's notes, the command bar's note when no command matches, a file's upload status, switched-off buttons and inputs. |
| `--line` | Lines that separate. |
| `--surface` | Something under the pointer, the open thread's row, the command bar's active command, or something switched off. |
| `--link`, `--link-hover` | Links; `--link` also in plain-text emails, and around the composer while files are dragged over it. |
| `--problem` | Something isn't working: an input marked `aria-invalid`, the composer's problem, and a file that can't be attached. |
| `--added`, `--mark` | Added text and search matches; defined for themes, unused by default. |

### Lines

| Variable | For |
|---|---|
| `--rule` | 1px in `--line`: between the panes, between rows and between the emails of a thread, and around each attachment. |
| `--rule-strong` | 2px in `--text`: around buttons, inputs, notices, the composer and the command bar. |

Corners are square and nothing casts a shadow.

## The page's structure and classes

These class names are the contract between the app and themes. The app is plain elements in
the page's own document: there is no Shadow DOM, so every part can be styled.

```
<div class="mm-app is-reading">
  <header class="mm-header">
    <h1 class="mm-title">modestmail</h1>
    <button type="button" class="mm-compose">New message</button>
    <button type="button" class="mm-commands" aria-keyshortcuts="Control+K Meta+K">Commands</button>
    <p class="mm-account">alice@example.test</p>
  </header>
  <div class="mm-main">
    <section class="mm-list-pane" aria-label="Threads">
      <h2 class="mm-list-title">Inbox</h2>
      <ul class="mm-list">
        <li class="mm-item is-unread is-selected" data-thread-id="t1">
          <a class="mm-row" href="#thread=t1" aria-current="true">
            <span class="mm-row-from">Casey Test</span>
            <span class="mm-row-count">3</span>
            <time class="mm-row-date" datetime="2026-12-04T17:46:00Z">5:46 PM</time>
            <span class="mm-row-subject">Offsite agenda</span>
            <span class="mm-row-preview">Looks good to me. Could we move the roadmap session…</span>
          </a>
        </li>
      </ul>
      <button type="button" class="mm-more">Show more</button>
    </section>
    <section class="mm-reader" aria-label="Thread">
      <a class="mm-back" href="#">Inbox</a>
      <article class="mm-thread">
        <header class="mm-thread-header">
          <h2 class="mm-thread-subject">Offsite agenda</h2>
          <div class="mm-thread-actions">
            <button type="button" class="mm-mark-unread">Mark unread</button>
          </div>
        </header>
        <section class="mm-email" data-email-id="e1">
          <header class="mm-email-header">
            <p class="mm-email-from"><span class="mm-email-name">Jordan Example</span> <span class="mm-email-address">jordan@example.test</span></p>
            <time class="mm-email-date" datetime="2026-12-02T16:11:00Z">Dec 2, 2026, 4:11 PM</time>
            <p class="mm-email-to">To: Alice <alice@example.test>, Casey Test <casey@example.test></p>
            <p class="mm-email-cc">Cc: Riley Placeholder <riley@example.test></p>
          </header>
          <div class="mm-email-actions">
            <button type="button" class="mm-reply">Reply</button>
            <button type="button" class="mm-reply-all">Reply all</button>
            <button type="button" class="mm-forward">Forward</button>
          </div>
          <p class="mm-email-truncated">This email is too long to show in full.</p>
          <button type="button" class="mm-load-images">Load remote content</button>
          <iframe class="mm-email-body" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" title="Email from Jordan Example"></iframe>
          <ul class="mm-attachments" aria-label="Attachments">
            <li class="mm-attachment">
              <a class="mm-attachment-link" href="…" download="notes.txt"><span class="mm-attachment-name">notes.txt</span> <span class="mm-attachment-size">245 bytes</span></a>
            </li>
          </ul>
        </section>
      </article>
    </section>
  </div>
  <section class="mm-notices" aria-label="Notices">
    <div class="mm-notice" role="alert">
      <p class="mm-notice-text">The plugin plugins/hello.js didn't start: it doesn't export a function as its default</p>
      <button type="button" class="mm-notice-dismiss">Dismiss</button>
    </div>
  </section>
</div>
```

- `.mm-app`: the whole app, filling the window. It carries the state class `is-reading` while
  a thread is open in the reader.
- `.mm-header`: the bar at the top.
- `.mm-title`: the app's name, in the header (hidden from view on narrow screens).
- `.mm-compose`: the button in the header that opens the composer. It is there only when the
  mail server offers sending.
- `.mm-commands`: the button in the header that opens the command bar. It is always there.
- `.mm-account`: the name of the account the page is connected to, in the header (hidden from view
  on narrow screens).
- `.mm-main`: holds the two panes.
- `.mm-list-pane`: the pane on the left.
- `.mm-list-title`: the heading of the list, the name of the mailbox it shows.
- `.mm-list`: the list of threads.
- `.mm-item`: one thread in the list, shown as its newest email in the Inbox: that email's
  sender, date, subject and preview. It carries `data-thread-id`, the state class `is-unread`
  while that email is unread, and the state class `is-selected` while its thread is open in
  the reader. It holds one `.mm-row`.
- `.mm-row`: the row itself, a link to the thread (`href="#thread=<id>"`) that holds the five
  parts below. It is marked `aria-current="true"` while its thread is open.
- `.mm-row-from`: who sent the thread's newest email in the Inbox.
- `.mm-row-count`: how many emails the thread holds; only threads with more than one have it.
- `.mm-row-date`: when the newest email arrived, a `<time>` whose `datetime` is the full date.
- `.mm-row-subject`: the newest email's subject.
- `.mm-row-preview`: the start of the newest email's text.
- `.mm-list-empty`: the message that stands in place of the list when the mailbox has no mail.
- `.mm-list-limit`: the note after the list, in place of the button, when the server won't give
  more threads than are shown.
- `.mm-more`: the button after the list, there while the mailbox has threads the list doesn't
  show. It loads the next of the newest threads, and is marked `aria-disabled="true"` while it
  loads.
- `.mm-reader`: the pane on the right. While a thread is open, it holds `.mm-back`, then the
  thread or a note in its place.
- `.mm-back`: the link back to the list, first in the reader whenever a thread is open: while
  it loads, on a note, and with the thread. Only narrow screens show it.
- `.mm-reader-note`: the note in the reader while a thread loads, or when it can't be shown,
  such as one that no longer exists.
- `.mm-thread`: the open thread: its header, then each of its emails, oldest first.
- `.mm-thread-header`: the top of the thread, holding its subject and its actions.
- `.mm-thread-subject`: the subject of the thread's first email.
- `.mm-thread-actions`: the thread's actions, after its subject. Only a thread with emails has
  them.
- `.mm-mark-unread`: the button that marks the thread unread and goes back to the list. It is
  marked `aria-disabled="true"` while it works.
- `.mm-email`: one email of the thread. It carries `data-email-id`.
- `.mm-email-header`: who sent the email, when, and to whom.
- `.mm-email-from`: the sender, as the two parts below.
- `.mm-email-name`: the sender's name, or their address when they have no name.
- `.mm-email-address`: the sender's address; only a sender with a name has it.
- `.mm-email-date`: when the email arrived, a `<time>` whose `datetime` is the full date.
- `.mm-email-to`: the email's recipients, after "To:"; only an email with To recipients has it.
- `.mm-email-cc`: the email's copied recipients, after "Cc:"; only an email with a Cc has it.
- `.mm-email-actions`: the row of buttons after the email's header, which open the composer filled
  in for the email. Every email has it when the mail server offers sending; an email that can't be
  shown doesn't.
- `.mm-reply`: replies to the email's sender, in `.mm-email-actions`.
- `.mm-reply-all`: replies to the email's sender and all its recipients, in `.mm-email-actions`.
- `.mm-forward`: forwards the email with the images and other media in its body and its
  attachments, in `.mm-email-actions`.
- `.mm-email-truncated`: the note that the email is too long to show in full; only an email
  cut short has it.
- `.mm-load-images`: the Load remote content button, which shows the email again with its images
  from the web; only an email with such images has it, and pressing it removes it.
- `.mm-email-body`: the frame the email is shown in.
- `.mm-attachments`: the list of the email's files that its frame doesn't show, after the frame:
  first any media in its body that can't be shown in place, then its attachments in the order
  the server gives them. Images the frame shows are left out, and so is a part the server lists
  both in the body and as an attachment. Only an email with such files has it.
- `.mm-attachment`: one attachment in the list. It holds one `.mm-attachment-link`.
- `.mm-attachment-link`: a link that downloads the attachment, holding the two parts below. A
  link without `href` means the server gave no download address, and it downloads nothing.
- `.mm-attachment-name`: the attachment's file name, or "Attachment" when it has none.
- `.mm-attachment-size`: the attachment's size, such as "245 bytes" or "1.5 kB".
- `.mm-email-problem`: the note an email that can't be shown holds instead, saying why. The
  thread's other emails still show.
- `.mm-notices`: the notices, over the panes in their top right corner, oldest first. It is
  always in the app, empty while there are none.
- `.mm-notice`: one notice, such as one naming a plugin that didn't start. It stays until it's
  dismissed.
- `.mm-notice-text`: what the notice says.
- `.mm-notice-dismiss`: the button that dismisses the notice.
- `.mm-screen`: the screens shown before the app, such as one saying the page can't start: a
  heading, a paragraph and a button.

### The composer

The composer is a modal `<dialog>` for writing an email, added at the end of the `<body>`,
outside `.mm-app`, the first time it opens. Its heading and its `aria-label` name what it is
writing: "New message", "Reply", "Reply all" or "Forward".

```
<dialog class="mm-composer" aria-label="Forward">
  <form class="mm-composer-form">
    <h2 class="mm-composer-title">Forward</h2>
    <label class="mm-composer-field"><span>To</span><input name="to" type="text" autocomplete="off"></label>
    <label class="mm-composer-field"><span>Cc</span><input name="cc" type="text" autocomplete="off"></label>
    <label class="mm-composer-field"><span>Subject</span><input name="subject" type="text"></label>
    <label class="mm-composer-field mm-composer-message"><span>Message</span><textarea name="body"></textarea></label>
    <ul class="mm-composer-attachments" aria-label="Attachments">
      <li class="mm-composer-attachment">
        <span class="mm-composer-attachment-name">notes.txt</span>
        <button type="button" class="mm-composer-attachment-remove" aria-label="Remove notes.txt">Remove</button>
      </li>
      <li class="mm-composer-attachment is-uploading">
        <span class="mm-composer-attachment-name">photo.jpg</span>
        <span class="mm-composer-attachment-status">Uploading…</span>
        <button type="button" class="mm-composer-attachment-remove" aria-label="Remove photo.jpg">Remove</button>
      </li>
    </ul>
    <p class="mm-composer-problem" role="alert">Check these addresses: bob@</p>
    <div class="mm-composer-actions">
      <button type="submit" class="mm-send">Send</button>
      <button type="button" class="mm-attach">Attach files</button>
      <input type="file" multiple hidden>
      <button type="button" class="mm-discard">Discard</button>
    </div>
  </form>
</dialog>
```

- `.mm-composer`: the dialog; its `::backdrop` covers the app behind it. It carries the state
  class `is-dropping` while files are dragged over it.
- `.mm-composer-form`: the form that holds everything else.
- `.mm-composer-title`: the dialog's heading, which names what the composer is writing.
- `.mm-composer-field`: a label with its text in a `<span>`, then the input it names.
- `.mm-composer-message`: the field for the email's text, a `<textarea>`.
- `.mm-composer-attachments`: the list of files the email carries: a forwarded email's images and
  attachments, and files you attach. It is there only while there are some.
- `.mm-composer-attachment`: one file in the list: its name, then its status if it has one, then
  its Remove button. A file of your own carries the state class `is-uploading` while it uploads,
  and `is-failed` when it can't be attached.
- `.mm-composer-attachment-name`: the file's name, or "Attachment" when it has none.
- `.mm-composer-attachment-status`: what is happening to a file of your own: "Uploading…", or why
  it can't be attached. Only such files have it.
- `.mm-composer-attachment-remove`: takes the file off the email. It is marked
  `aria-disabled="true"` while the email is being sent.
- `.mm-composer-problem`: what stops the email from being sent, such as an address that isn't
  valid or an error from the mail server. It is there only while there is a problem.
- `.mm-composer-actions`: the row of buttons.
- `.mm-send`: sends the email. It is marked `aria-disabled="true"` and says "Sending…" while the
  email is being sent, when the fields are `readonly`.
- `.mm-attach`: opens the file picker, to attach files of your own. It is there only when the
  mail server takes uploads, and is marked `aria-disabled="true"` while the email is being sent.
- `.mm-discard`: closes the composer without sending, asking first if anything is written or
  attached; Escape does the same. It is marked `aria-disabled="true"` while the email is being
  sent.

### The command bar

The command bar is a modal `<dialog>` that lists every command that can run now and runs the one
picked. Ctrl+K or ⌘K, or `.mm-commands` in the header, opens it. It is added at the end of the
`<body>`, outside `.mm-app`, the first time it opens:

```
<dialog class="mm-command-bar" aria-label="Commands">
  <input class="mm-command-input" type="text" role="combobox" aria-expanded="true" aria-controls="mm-command-list" aria-autocomplete="list" aria-activedescendant="mm-command-0" placeholder="Type a command" autocomplete="off" aria-label="Command">
  <ul class="mm-command-list" id="mm-command-list" role="listbox" aria-label="Commands" tabindex="-1">
    <li class="mm-command is-active" id="mm-command-0" role="option" aria-selected="true">New message</li>
    <li class="mm-command" id="mm-command-1" role="option" aria-selected="false">Go to Inbox</li>
  </ul>
  <p class="mm-command-none">No commands match.</p>
</dialog>
```

- `.mm-command-bar`: the dialog; its `::backdrop` covers the app behind it.
- `.mm-command-input`: where the person types to narrow the list down to the commands whose title
  holds every word typed.
- `.mm-command-list`: the commands that match, in the order they were added. It is empty when
  none match.
- `.mm-command`: one command, its title. It carries the state class `is-active`, and
  `aria-selected="true"`, while it is the one Enter runs; the arrow keys and the pointer move it.
- `.mm-command-none`: the note after the empty list; it is there only when no command matches.

### Layout

`core/core.css` puts the list pane (between 18rem and 26rem) and the reader (the rest) side by
side, each scrolling on its own, and hides `.mm-back`. At 48rem and narrower, the list or the open
thread fills the screen: opening a thread hides the list, and `.mm-back` returns to it. The
header's `.mm-title` and `.mm-account` are hidden from view, though screen readers still read
them, and `.mm-compose` and `.mm-commands` share the header's width. A row of
the list, `.mm-row`, is a grid: the sender and, right after it, the count on the first line, with
the date at the end of that line, then the subject, then the preview, the sender, subject and
preview each cut short with an ellipsis. The thread's actions sit in a row, and so do an
email's buttons; each row wraps when the reader is too narrow for it. Each email's frame is
as wide as the reader and as tall as the email. The email's attachments sit in a row under its
frame and wrap onto more lines; a name too long for the reader wraps, anywhere if it has to,
and the size beside it stays on one line.

In the header, the title takes the room left over; the buttons and the account's name sit after
it, the buttons keeping their width.

The composer is 40rem wide, or the window's width less 2rem if that is smaller, and at most the
window's height less 2rem. Its fields are one above the other, each its label above its input,
and its buttons are in a row. The message is at least 12rem tall and can be made taller. Each
attached file is a row, its name taking the room its Remove button leaves, with its status, if
any, on a line of its own under them. At 48rem and narrower the composer fills the screen.

The command bar is 36rem wide, or the window's width less 2rem if that is smaller. Its top is a
tenth of the window's height down, and it is at most four fifths of the window's height tall. Its
input is above the list and as wide as the bar, and the list scrolls when the bar has no room for
all of it.

The notices sit over the panes, in their top right corner, under the header. They stack one
above the other, each 24rem wide or the window's width less 2rem, whichever is narrower, with its
text before the button. They take at most the panes' height and scroll past that. Around and
between them, clicks go through to the panes. With none, the area is hidden.

### The email frame

Each email is shown in a frame of its own: a separate document with its own small stylesheet.

- A plain-text email takes the theme's `--font`, `--text`, `--page` and `--link`, and its colour
  scheme, so it is dark when the page is.
- An HTML email is shown as its sender wrote it, on a light page, unless it declares it supports
  dark mode: with a `color-scheme` or `supported-color-schemes` meta tag that names `dark`, or
  with `prefers-color-scheme: dark` or a `color-scheme` that names `dark` in its styles. Such an
  email follows the page's colour scheme, on the system's own colours.

Themes don't otherwise reach inside the frame: they style around it, such as its margins and the
header above it. Browsers give a frame a border, and `core/core.css` leaves it, so a theme should
reset it, such as with `border: 0`.

## Writing a theme

### Changing only variables

The smallest theme sets some of the default theme's variables, listed after it:

```json
{ "themes": ["themes/default.css", "themes/warm.css"] }
```

```css
/* themes/warm.css */
:root {
  --font: Georgia, "Times New Roman", serif;
  --page: light-dark(#fbf7f0, #1d1a16);
  --surface: light-dark(#f1e9dc, #2e2922);
  --link: light-dark(#8a3b12, #f0a46c);
}
```

Being unlayered, these win over the default theme's own values.

### Replacing the default theme

A theme that stands alone lists only itself and draws everything, building on the structure
and classes above:

```json
{ "themes": ["themes/plain.css"] }
```

```css
/* themes/plain.css */
@layer mm-theme {
  :root {
    color-scheme: light dark;
  }

  body {
    margin: 0;
    font: 1rem/1.5 system-ui, sans-serif;
  }

  .mm-header {
    gap: 0.5rem;
    padding: 0.5rem 1rem;
    border-bottom: 1px solid GrayText;
  }

  .mm-title {
    margin: 0;
    font-size: 1.125rem;
  }

  .mm-list-pane {
    border-right: 1px solid GrayText;
  }

  .mm-reader {
    padding: 0 1rem;
  }
}
```
