# Themes

A theme is a CSS file. modestmail's own stylesheet, `core/core.css`, only lays the app out:
where the panes go, how they scroll, and what is hidden when. Everything you see, colour, type,
spacing and lines, comes from the themes.

## How themes load

`config.json` lists the themes under `themes`, as paths relative to `config.json`. The default
is `["themes/default.css"]`. The page adds them after `core/core.css`, in the order listed, so
a later theme overrides an earlier one.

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
narrow screen while no thread is open.

The command `reload` ("Reload plugins and themes") re-adds the theme stylesheets, so you can
edit a theme and see it without reloading the page.

## The default theme's variables

The default theme names every value it uses on `:root`. A theme that sets these changes the
whole app. Colours are written as `light-dark(light, dark)` and follow the person's light or
dark setting.

### Type

| Variable | For |
|---|---|
| `--font` | The one family for all text. |
| `--font-mono` | Code and shortcut keys. |
| `--base-size` | The root font size, as a percentage. |
| `--leading` | Line height. |
| `--text-small` | Dates, previews, the status line, shortcut keys. |
| `--text-body` | Body text. |
| `--text-h3`, `--text-h2`, `--text-h1` | Heading sizes: the view's title uses `--text-h3`, the thread's subject `--text-h2`, the screens before the app `--text-h1`. `--text-h2` and `--text-h1` come down a step below 40rem. |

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
| `--text` | Words, the selection bar, and the lines that matter. |
| `--muted` | Words that support other words: dates, previews, the status line. |
| `--line` | Lines that separate. |
| `--surface` | Something selected, active or under the pointer, or switched off. |
| `--link`, `--link-hover` | Links. |
| `--problem` | Something isn't working: error notices and error messages. |
| `--added`, `--mark` | Added text and search matches; defined for themes, unused by default. |

### Lines

| Variable | For |
|---|---|
| `--rule` | 1px in `--line`: between rows, emails and panes, and above the status line. |
| `--rule-strong` | 2px in `--text`: around buttons, inputs and the command bar. |

Corners are square and nothing casts a shadow.

### The reader: the email frame

Each email is shown in its own frame, a separate document the page's stylesheets don't reach.
When an email is shown, the page reads the computed values of these variables on `:root`, and
the page's computed `color-scheme`, and writes them into the frame's own stylesheet:

| Variable | For | Default |
|---|---|---|
| `--reader-font` | Plain-text emails' font. | `var(--font)` |
| `--reader-text` | Plain-text emails' text colour. | `var(--text)` |
| `--reader-page` | Plain-text emails' background. | `var(--page)` |
| `--reader-link` | Links in plain-text emails. | `var(--link)` |
| `--reader-html-text` | HTML emails' text colour. | `#0b0c0c` |
| `--reader-html-page` | HTML emails' background. | `#ffffff` |
| `--reader-html-link` | Links in HTML emails. | `#1a5fb4` |

An email with any HTML part takes the `--reader-html-*` colours, links included, since HTML
emails are mostly written for a light page; a plain-text email takes the `--reader-*` ones. A
value written with `var()` arrives with the variable already substituted; a `light-dark()`
value is resolved inside the frame, by the `color-scheme` copied with it.

Inside the frame, plain text sits in `<div class="mm-text">`. The frame's stylesheet sets the
body's margin, padding and colours, sizes `html` and `body` with `box-sizing: border-box` (so
a body as tall as the frame includes its padding), keeps images within the width, and keeps
plain text's line breaks; the email's own styles come after it.

Emails already shown keep the values they were drawn with until the thread is opened again;
`reload` reopens the open thread.

## The page's structure and classes

These class names are the contract between the app and themes. The app is plain elements in
the page's own document: there is no Shadow DOM, so every part can be styled.

```
<div class="mm-app">
  <header class="mm-header">
    <button class="mm-menu-button">Menu</button>
    <button class="mm-back-button">Back</button>
    <h1 class="mm-title">{the current view's title}</h1>
    <button class="mm-commands-button">Commands <kbd>{the palette's shortcut}</kbd></button>
  </header>
  <div class="mm-main">
    <nav class="mm-sidebar">                         only while there are panels
      <section class="mm-panel" data-panel="{id}">…</section>
    </nav>
    <section class="mm-list-pane">
      <ol class="mm-list" role="listbox">
        <li class="mm-item" role="option" data-thread-id="…" aria-selected="…">{listRow}</li>
      </ol>
      <button class="mm-more">Show more</button>      only when more threads exist
      <p class="mm-empty">No threads</p>              only when the view is empty
      <div class="mm-notice is-error"><p>…</p></div>  when loading fails
    </section>
    <section class="mm-reader">
      <p class="mm-reader-empty">No thread open</p>   when none is open
      <h2 class="mm-thread-subject">…</h2>
      <article class="mm-email">
        {emailHeader}
        <iframe class="mm-email-body"></iframe>
        {attachments}
      </article>
    </section>
  </div>
  <footer class="mm-status">
    <p class="mm-status-message" role="status"></p>
    <ul class="mm-status-items"><li data-status="{key}" data-plugin="{plugin}">…</li></ul>
  </footer>
  <dialog class="mm-palette">
    <label>…</label>
    <p class="mm-palette-hint">…</p>                  when a prompt has a hint
    <input class="mm-palette-input">
    <ul class="mm-palette-list">                       not in a prompt
      <li class="mm-palette-item">{title} <span class="mm-palette-item-hint">…</span> <span class="mm-palette-keys">…</span></li>
    </ul>
  </dialog>
</div>
```

### State classes

| On | Class | When |
|---|---|---|
| `.mm-app` | `is-reading` | A thread is open. On a narrow screen the reader then replaces the list. |
| `.mm-app` | `is-sidebar-open` | The menu button opened the sidebar. Only narrow screens use it. |
| `.mm-app` | `has-panels` | The sidebar has panels. |
| `.mm-item` | `is-selected` | The selected row (also `aria-selected="true"`). |
| `.mm-item` | `is-unread` | The row's email has no `$seen` keyword. |
| `.mm-item` | `is-flagged` | The row's email has the `$flagged` keyword. |
| `.mm-palette-item` | `is-active` | The item Enter would choose (also `aria-selected="true"`). |
| `.mm-status-message` | `is-error` | The message is an error. |
| `.mm-notice` | `is-error` | The notice is about a failure. |

### What the default renderers draw

Plugins can replace these; these are the classes the core's own renderers use.

- A list row: `<div class="mm-row">` holding `.mm-row-from` (the sender's name, else address),
  `<time class="mm-row-date">`, `.mm-row-subject`, `.mm-row-preview`, `.mm-row-count` (the
  thread's email count, only when over 1) and `.mm-row-attachment` (a visually hidden "Has
  attachment", only when there is one).
- An email's header: `<header class="mm-email-header">` holding `.mm-email-from` (the name,
  then the address in `.mm-email-address`), `.mm-email-to` (a span each for To and Cc) and
  `.mm-email-date`.
- The attachments: `<ul class="mm-attachments">` of `<li><button class="mm-attachment">`.

### Other classes

- `.mm-screen`: the screens shown before the app, such as a sign-in problem: a heading, a
  paragraph and a button.
- `.mm-visually-hidden`: hidden from sight but read by screen readers.

### Layout

`core/core.css` puts the sidebar (when it has panels), the list (between 18rem and 26rem) and
the reader (the rest) side by side, each scrolling on its own. At 48rem and narrower there is
one pane at a time: the list, or the reader while `is-reading`, or the sidebar while
`is-sidebar-open`. The menu button shows only there, and only with `has-panels`; the back
button only there, and only with `is-reading`.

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
  --reader-font: Georgia, "Times New Roman", serif;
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
    --reader-font: system-ui, sans-serif;
    --reader-text: CanvasText;
    --reader-page: Canvas;
    --reader-link: LinkText;
    --reader-html-text: #000000;
    --reader-html-page: #ffffff;
    --reader-html-link: #0000ee;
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

  .mm-list {
    margin: 0;
    padding: 0;
  }

  .mm-item {
    padding: 0.5rem 1rem;
    border-bottom: 1px solid GrayText;
    cursor: pointer;
  }

  .mm-item.is-selected {
    background: Highlight;
    color: HighlightText;
  }

  .mm-item.is-unread .mm-row-subject {
    font-weight: 700;
  }

  .mm-reader {
    padding: 0 1rem;
  }

  .mm-email + .mm-email {
    border-top: 1px solid GrayText;
  }

  .mm-palette-item.is-active {
    background: Highlight;
    color: HighlightText;
  }
}
```

Set all seven reader variables in a theme that stands alone: the email frame reads them from
the page and has no defaults of its own.
