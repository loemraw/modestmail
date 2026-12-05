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
every rule in a later one, so no theme can show what the layout hides, such as the reader on a
narrow screen.

## The default theme's variables

The default theme keeps its fonts, sizes, spaces, colours and most of its lines in variables on
`:root`, so a theme can restyle the app by setting them. Colours are written as `light-dark(light, dark)` and follow the person's light or
dark setting.

### Type

| Variable | For |
|---|---|
| `--font` | The one family for all text. |
| `--font-mono` | Code. |
| `--base-size` | The root font size, as a percentage. |
| `--leading` | Line height. |
| `--text-small` | The account's name in the header, and a row's count, date and preview. |
| `--text-body` | Body text. |
| `--text-h3`, `--text-h2`, `--text-h1` | Heading sizes: the header's title and the list's title use `--text-h3`, the screens before the app `--text-h1`. `--text-h2` and `--text-h1` come down a step below 40rem. |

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
| `--page` | What everything sits on. |
| `--text` | Words, and the lines that matter. |
| `--muted` | Words that support other words: the account's name in the header, a read thread's sender and subject, a row's count, date and preview, the empty Inbox's message and the limit note, switched-off buttons and inputs. |
| `--line` | Lines that separate. |
| `--surface` | Something under the pointer, or switched off. |
| `--link`, `--link-hover` | Links. |
| `--problem` | Something isn't working: an input marked `aria-invalid`. |
| `--added`, `--mark` | Added text and search matches; defined for themes, unused by default. |

### Lines

| Variable | For |
|---|---|
| `--rule` | 1px in `--line`: between the panes and between rows. |
| `--rule-strong` | 2px in `--text`: around buttons and inputs. |

Corners are square and nothing casts a shadow.

## The page's structure and classes

These class names are the contract between the app and themes. The app is plain elements in
the page's own document: there is no Shadow DOM, so every part can be styled.

```
<div class="mm-app">
  <header class="mm-header">
    <h1 class="mm-title">modestmail</h1>
    <p class="mm-account">alice@example.test</p>
  </header>
  <div class="mm-main">
    <section class="mm-list-pane" aria-label="Threads">
      <h2 class="mm-list-title">Inbox</h2>
      <ul class="mm-list">
        <li class="mm-item is-unread" data-thread-id="t1">
          <span class="mm-row-from">Casey Test</span>
          <span class="mm-row-count">3</span>
          <time class="mm-row-date" datetime="2026-12-04T17:46:00Z">5:46 PM</time>
          <span class="mm-row-subject">Offsite agenda</span>
          <span class="mm-row-preview">Looks good to me. Could we move the roadmap session…</span>
        </li>
      </ul>
      <button type="button" class="mm-more">Show more</button>
    </section>
    <section class="mm-reader" aria-label="Thread"></section>
  </div>
</div>
```

- `.mm-app`: the whole app, filling the window.
- `.mm-header`: the bar at the top.
- `.mm-title`: the app's name, in the header.
- `.mm-account`: the name of the account the page is connected to, in the header.
- `.mm-main`: holds the two panes.
- `.mm-list-pane`: the pane on the left.
- `.mm-list-title`: the heading of the list, the name of the mailbox it shows.
- `.mm-list`: the list of threads.
- `.mm-item`: one thread in the list, shown as its newest email in the Inbox: that email's
  sender, date, subject and preview. It carries `data-thread-id`, and the state class
  `is-unread` while that email is unread. It holds the five parts below.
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
- `.mm-reader`: the pane on the right.
- `.mm-screen`: the screens shown before the app, such as one saying the page can't start: a
  heading, a paragraph and a button.

### Layout

`core/core.css` puts the list pane (between 18rem and 26rem) and the reader (the rest) side by
side, each scrolling on its own. At 48rem and narrower the reader is hidden. A row of the list is a
grid: the sender and, right after it, the count on the first line, with the date at the end of
that line, then the subject, then the preview, the sender, subject and preview each cut short
with an ellipsis.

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
