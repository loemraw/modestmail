# The vim plugin

The vim plugin moves around the list and the open thread with vim's keys: `j` and `k`, counts
such as `3j`, keys of more than one key such as `gg`, and maps of your own from a vimrc. It
doesn't change how you type in the composer or in any other field.

## Turning it on

List `plugins/vim/vim.js` under `plugins` in `config.json`, with or without options:

```json
{
  "plugins": [
    { "module": "plugins/vim/vim.js", "options": { "vimrc": ["let mapleader = \",\"", "nnoremap <leader>i :go-to-inbox<CR>"] } }
  ]
}
```

`"plugins": ["plugins/vim/vim.js"]` turns it on with its own keys only. The `vimrc` option is
described [below](#the-vimrc-option).

## Keys

What a key does depends on where you are: in the list, or reading a thread. You are reading a
thread from when it opens until you go back to the list, also on a wide screen, where the list
shows beside it.

In the list, the cursor is the row that has focus, drawn by the theme's focus ring. Moving it
focuses another row and scrolls the list to show it, and stops at the first and the last row.
With no row focused, every move except `gg` and `G` focuses the first row. Reading a thread, the
same keys scroll the thread instead.

| Keys | In the list | Reading a thread |
|---|---|---|
| `j` / `k` | Moves the cursor down / up a row. | Scrolls down / up 40 pixels. |
| `Ctrl+d` / `Ctrl+u` | Moves the cursor down / up half the rows the list shows. | Scrolls down / up half the thread's height. |
| `gg` | Moves the cursor to the first row. | Scrolls to the top. |
| `G` | Moves the cursor to the last row. | Scrolls to the bottom. |
| `o` | Opens the cursor's row. | Nothing. |
| `}` / `{` | Nothing. | Scrolls the next / previous email to the top. |
| `J` / `K` | Nothing. | Opens the next / previous thread in the list; on a wide screen, the cursor moves to its row. |
| `u` | Nothing. | Goes back to the list, with the cursor on the thread's row, on any screen. |
| `c` | Opens the composer for a new message. | The same. |
| `r` / `a` / `f` | Nothing. | Replies to the sender of, replies to all on, or forwards the thread's newest email, as the Reply, Reply all and Forward commands do. |
| `U` | Nothing. | Marks the thread unread and goes back to the list, as the Mark unread command does. |
| `:` | Opens the command bar. | The same. |

### Counts

A number typed before a key is its count, which says how many times, or which row:

- `3j` moves three rows down, or scrolls 120 pixels.
- `5G` and `5gg` move the cursor to the fifth row. Reading a thread, `gg` and `G` ignore it.
- `3}` scrolls three emails on, and `2J` opens the thread two rows down. Moves stop at the ends
  of the list and the thread.

A count starts with a digit from 1 to 9; `0` adds to a count but doesn't start one. Counts stop
at 9999. Keys that don't use a count ignore it.

### Keys of more than one key

`gg` is two keys. After the first `g`, the plugin waits for the next key as long as it takes. A
key that doesn't finish `gg` drops the `g`, and any count, and is read on its own: `gj` is
`j`. `Esc` drops a count or keys that are waiting, and so do a click in the page, focus moving
into a field, a dialog or an email, and leaving the page for another tab or window.

### Keys left to the page

The plugin leaves a key to the page, which then does what it always does with it:

- while the composer or the command bar is open;
- while you type in a field, such as the composer's or a field in an email;
- with ⌘ held, such as `⌘K`;
- with Alt or Option held, except for a symbol it types, such as `{` on keyboards that need
  Option or AltGr for it;
- with Ctrl held together with Shift or with a key that isn't a character;
- when it doesn't use the key, such as Tab, which moves focus, Enter, which opens the row that
  has focus, Space, the arrows, and `Ctrl+K`, which opens the command bar;
- when another plugin or the page has already taken it.

A key that starts a map, such as the leader, is held for the map, and no longer does what it
did in the page: with Space as the leader, Space no longer scrolls or presses buttons.

Keys pressed in an email work as they do anywhere else in the page.

## Commands

The plugin adds two commands to the command bar, which do what `J` and `K` do:

| `id` | Title | Available |
|---|---|---|
| `vim.next-thread` | Next thread | While a thread is open and the list has a thread after it. |
| `vim.previous-thread` | Previous thread | While a thread is open and the list has a thread before it. |

## The vimrc option

The `vimrc` option holds lines like those of vim's own vimrc: maps of your own, the leader and
how long to wait for the rest of a map. It is a list of strings, each one line, or one string
whose lines are separated by line breaks:

```json
{
  "module": "plugins/vim/vim.js",
  "options": {
    "vimrc": [
      "\" The leader is a comma.",
      "let mapleader = \",\"",
      "nnoremap <leader>i :go-to-inbox<CR>",
      "nnoremap <leader>n :vim.next-thread<CR>",
      "nnoremap n j",
      "nnoremap e k",
      "nnoremap J <Nop>",
      "set timeoutlen=500"
    ]
  }
}
```

Leading spaces and colons are ignored, and so are blank lines and lines that start with `"`,
which are comments. A line can't end with a comment. Each line is one of these:

| Line | What it does |
|---|---|
| `nnoremap {lhs} {rhs}`, `noremap {lhs} {rhs}` | Maps the keys `{lhs}` to `{rhs}`. The keys of `{rhs}` go to the plugin's own keys as they are. |
| `nmap {lhs} {rhs}`, `map {lhs} {rhs}` | Maps the keys `{lhs}` to `{rhs}`. The keys of `{rhs}` can be maps themselves. |
| `unmap {lhs}`, `nunmap {lhs}` | Removes the map of `{lhs}`. |
| `mapclear`, `nmapclear` | Removes every map. |
| `let mapleader = ","` | Sets the leader. |
| `set timeoutlen=500`, `set tm=500` | Sets how long to wait for the rest of a map, in milliseconds. |

Every map works in the list and reading a thread, as vim's normal-mode maps do, so `map` and
`noremap` are the same as `nmap` and `nnoremap`. Mapping keys that are mapped already replaces
their map.

### Maps

In a map line, `{lhs}` is the first word after the command, and `{rhs}` is the rest of the line.
`<silent>` may come before `{lhs}`, and changes nothing; other map arguments, such as `<buffer>`
or `<expr>`, aren't supported. `{rhs}` is one of:

- Keys, which the map types for you: `nnoremap <leader>d 3j`. A space in them is `<Space>`.
- `:id<CR>`, which runs the command with that id, as `runCommand` does: any command the command
  bar offers, whether the core's, which [plugins.md](plugins.md#commands) lists, another
  plugin's or this plugin's own. `nnoremap <leader>i :go-to-inbox<CR>` goes back to the Inbox.
- `<Nop>`, which does nothing. `nnoremap J <Nop>` turns `J` off. The plugin's own keys aren't
  maps, so `unmap` can't remove them.

A count typed before a map goes with the keys it types: with `nnoremap n j`, `3n` moves three
rows. A map that runs a command or does nothing drops the count.

With `nmap`, the keys of `{rhs}` are mapped again, except, as in vim, its own `{lhs}` when
`{rhs}` starts with it: `nmap } }k` scrolls to the next email and back 40 pixels, rather than
mapping `}` again. The maps one key sets off can expand at most 100 times; past that, the plugin
stops and drops the rest of their keys, so maps that type each other stop.

### Key notation

Keys are written as in vim. A character is its own key, and these names, in any case, stand for
others:

| Name | Key |
|---|---|
| `<Space>` | Space |
| `<CR>`, `<Enter>`, `<Return>` | Enter |
| `<Esc>`, `<Tab>`, `<BS>`, `<Del>` | Escape, Tab, Backspace, Delete |
| `<Up>`, `<Down>`, `<Left>`, `<Right>` | The arrows |
| `<Home>`, `<End>`, `<PageUp>`, `<PageDown>` | Home, End, Page Up, Page Down |
| `<F1>` … `<F12>` | The function keys |
| `<C-d>` | Ctrl and a character, here `d`, whatever its case |
| `<S-Tab>` | Shift and Space or one of the named keys above, here Tab |
| `<lt>`, `<Bar>`, `<Bslash>` | `<`, `\|`, `\` |
| `<Leader>` | The leader |

Shift and Space, or Shift and a named key, is a key of its own: a `<Space>` map doesn't run on
Shift and Space. A `<` that doesn't start one of these names is a `<` of its own: `<foo>` is five
keys.

### The leader

The leader is `\` until a `let mapleader` line sets another, such as `let mapleader = ","` or
`let g:mapleader = " "`. Its value is one key, as a vim string: in double quotes, where `\<Space>`
or another name above is that key, `\\` is `\` and `\"` is `"`; or in single quotes, where
everything is as written and `''` is `'`.

`<Leader>` in a map stands for the leader set by the lines before it, as in vim: a later
`let mapleader` changes only the maps after it.

### timeoutlen

When the keys typed are all of one map but also the start of a longer one, or only the start of
a map, the plugin waits `timeoutlen` milliseconds, 1000 unless a `set timeoutlen` line says
otherwise, for the next key. When none comes, or the next key makes the keys match no map, the
plugin runs the longest map the keys start with, as vim does, and reads the keys after it again,
as if typed. Keys that start with no map are read as the plugin's own keys. With
`nnoremap ,a j` and `nnoremap ,ab k`, `,a` moves down a row once the wait is over, `,ab` moves
up at once, and `,aj` moves down two rows at once. The plugin's own `gg` isn't a map, and waits
as long as it takes.

### A line the plugin can't use

When a line of the vimrc can't be used, the plugin doesn't start: its keys and commands do
nothing, and the page shows a notice naming the first such line, counted from 1, and why. With
`["nnoremap n j", "imap jk <Esc>"]` as the vimrc, the notice says:

> The plugin plugins/vim/vim.js didn't start: vimrc line 2: imap isn't supported

A `vimrc` that isn't a string or a list of strings stops it too:

> The plugin plugins/vim/vim.js didn't start: the vimrc option must be a string or a list of strings

The other plugins and the Inbox start all the same.
