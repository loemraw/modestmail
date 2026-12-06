# Exploring

`tests/explore/explore.py` lets a person or an agent use modestmail the way a person does, one
step at a time from the shell. After each step it prints what the page then shows: the screen,
where the focus is, which dialogs are open, any errors, and a screenshot. It also measures how
much of the app's JavaScript the session ran, so a second session knows which parts nobody has
reached yet.

Use it to try the app as someone would and to notice what behaves oddly: an error, a step that
changes nothing, focus that ends up somewhere unexpected, a screen that doesn't match the
screenshot.

People rarely take the straight path. Besides finishing what they start, they:

- back out of something halfway, with whatever their device offers: a Cancel or Close button,
  Escape on a keyboard, a click or tap outside it, the browser's Back;
- change their mind and start over, or do the same thing twice in quick succession;
- get interrupted: mail arrives, they turn the phone, they come back later;
- go back and forth between screens.

It needs Docker. Run it from the repository's root.

```sh
python3 tests/explore/explore.py start
python3 tests/explore/explore.py do click link "Offsite agenda"
python3 tests/explore/explore.py do click button Reply 1
python3 tests/explore/explore.py do type "Sounds good"
python3 tests/explore/explore.py do press Control+Enter
python3 tests/explore/explore.py coverage
python3 tests/explore/explore.py stop
```

## start

```sh
python3 tests/explore/explore.py start [--device laptop|phone] [--config PATH]
```

`start` starts a Stalwart with the account `alice@example.test` and the mail in `dev/seed/`,
serves the app with `dev/serve.py`, and opens it in Chromium. It then prints the first
observation, step 0, with the whole screen. A session that is already running is removed
first, with its mail, and `tests/explore/output/` is emptied.

- `--device laptop`, the default: a 1280×800 window, with a mouse and a keyboard.
- `--device phone`: a 390×844 window with a touch screen and no keyboard but the one on the
  screen, as a phone shows the page. A phone shows that keyboard only while a field you can type
  in has the focus, so in a phone session:
  - `press` and `type` work only while such a field has the focus;
  - `press` takes only `Enter`, `Backspace` and single characters;
  - `scroll` drags a finger instead of turning a wheel: 600 pixels up or down through the middle
    of the window, stopping before it lifts, so the page moves by about that much.
- `--config PATH`: the `config.json` the page gets, a file in the repository; by default
  `tests/e2e/config.json`, which has no plugins. To explore plugins, give a config that lists
  them.

## do

```sh
python3 tests/explore/explore.py do STEP...
```

`do` takes one step, then prints an observation. The step is the words after `do`; quote a word
that has spaces, such as a name or text to type. A step that fails still prints an
observation, which starts with why, and `do` exits with 0. `do` exits with another status only
when no session is running or the session doesn't answer within 60 seconds; then `start` a new
one.

### Naming what to click

The screen names each element by its role and accessible name, such as `button "Reply"`,
`link "Morgan Demo 5:26 AM Lunch tomorrow? …"` or `textbox "Subject"`. `click` and `tap` take
the same two: `ROLE NAME` finds the elements with that role whose name holds `NAME`, whatever
its case, so `link Lunch` finds that link. When several match, the step fails and lists the
first ten; add their number, from 1, to choose one:

```sh
python3 tests/explore/explore.py do click button Reply
# failed: 6 button elements have names holding "Reply"; add N to say which:
#   1. Reply
#   2. Reply all
#   ...
python3 tests/explore/explore.py do click button Reply 1
```

A click waits up to 5 seconds for its element to take it: visible, enabled and not covered by
something else. If it doesn't, the step fails and says what was in the way.

### Steps

| Step | What it does | Example |
|---|---|---|
| `look` | Nothing; prints the whole screen. | `do look` |
| `click ROLE NAME [N]` | Clicks the element. | `do click button "Mark unread"` |
| `click outside` | Clicks the window outside the open dialog, at the middle of the largest strip of the window the dialog leaves free, as a person does to dismiss it. Fails when no dialog is open or the dialog fills the window. | `do click outside` |
| `tap ROLE NAME [N]` | Taps the element. Only in a session started with `--device phone`. | `do tap link Lunch` |
| `tap outside` | Taps the window outside the open dialog, at the middle of the largest strip of the window the dialog leaves free, as a person does to dismiss it. Fails when no dialog is open or the dialog fills the window. Only in a session started with `--device phone`. | `do tap outside` |
| `press KEYS` | Presses a key, or keys held together, joined by `+`: `Escape`, `Enter`, `Tab`, `Shift+Tab`, `ArrowDown`, `Control+K`, `Control+Enter`, `j`. In a phone session, only `Enter`, `Backspace` or a single character, and only while a field you can type in has the focus. | `do press Control+K` |
| `type TEXT` | Types the text into whatever has the focus. In a phone session, only while a field you can type in has the focus. | `do type "See you at noon"` |
| `scroll up\|down` | Turns the mouse wheel by 600 pixels at the middle of the window. In a phone session, a finger drags 600 pixels up or down through the middle of the window instead and stops before it lifts, so the page moves by about that much. | `do scroll down` |
| `resize laptop\|phone` | Gives the window a laptop's or a phone's size. Whatever the size, the session keeps the input it started with: a phone session keeps touch, the on-screen keyboard's rules and the finger drag. | `do resize phone` |
| `back`, `forward` | The browser's Back and Forward. | `do back` |
| `reload` | Reloads the page. | `do reload` |
| `wait SECONDS` | Waits, up to 30 seconds. | `do wait 2` |
| `receive SUBJECT` | Mail arrives from outside: a short plain-text email from `Sam Sender <sam@example.test>` to `alice@example.test`, with that subject, lands in the Inbox. | `do receive "Bike ride Saturday"` |
| `choose FILE...` | Gives the open file picker these files: `notes.txt` (a few lines of text), `photo.png` (a small image), `report.pdf` (a small PDF). | `do choose notes.txt photo.png` |
| `choose none` | Closes the open file picker without a file. | `do choose none` |
| `answer yes\|no` | Answers the browser dialog that is waiting. | `do answer no` |

## Browser dialogs and file pickers

A step that makes the page ask with the browser's own `confirm`, `alert` or `prompt` leaves the
question open, as a person would see it, and the observation says so:

```
Step 5: press Escape
done
Address: #thread=y
Browser dialog waiting: confirm "Discard this message?"
The page is paused until the dialog is answered, so it can't be read or photographed.
```

Until it's answered, every step except `answer` and `look` fails. `answer yes` presses OK, and
a prompt gets the text it suggests; `answer no` presses Cancel. The step that opened the dialog
then finishes, and the observation shows the page again.

A page can also ask on its own, later, from a timer. If the dialog opens while the explorer
reads the page, the page stops answering, and after 5 seconds the observation shows the dialog
instead. The coverage reading the explorer had asked for comes once the dialog is answered, and
is counted then.

A file picker waits the same way: the observation says `File picker open (multiple: yes)` or
`(multiple: no)`, and every step except `choose` and `look` fails until `choose` gives it files
or closes it. The page isn't paused while a picker is open, so the observation shows it.

## Observations

```
Step 3: click button Reply 1
done
Address: #thread=y
Open dialogs: "Reply"
Focus: textbox "Message"
Screen:
+- dialog "Reply":
+  - heading "Reply" [level=2]
+  - text: To
+  - textbox "To": Jordan Example <jordan@example.test>
...
Screenshot: tests/explore/output/step-003.png
```

Before it observes, the explorer lets the page settle: it waits until the page has had no
request running for 0.3 seconds, apart from its long-lived event stream, for up to 5 seconds.
Then an observation has, in this order:

1. `Step N:` and the step as given, then `done` or `failed:` and why.
2. `Not settled after 5 seconds`, with the requests still running, if the page didn't settle.
3. `Address:` the part of the page's address after `#`, or `/` when there is none. When the page
   has left the app, the whole address.
4. `The page reloaded or left on its own`, when the page navigated itself during the step; see
   [Coverage](#coverage).
5. `Browser dialog waiting:` or `File picker open`, when one is.
6. `Open dialogs:` the names of the page's own open dialogs, such as the composer or the command
   bar, or `none`.
7. `Focus:` the role and name of the element that has the focus, or `the page` when none has.
8. `Errors since the last step:` uncaught errors in the page, console errors and warnings,
   requests that failed, and answers with a status of 400 or more, each with its method and
   path. Left out when there were none.
9. `Screen:` the page as its accessibility tree shows it. After `look` and `start`, the whole
   screen; after other steps, only the lines that changed: `+` for a new line, `-` for one that
   went, or `(no change)`. More than 80 changed lines are cut short; `look` shows them all.
10. `Screenshot:` a picture of the window after the step.

An email's body is shown in a frame of its own, which the screen lists only as `iframe`: what an
email says is in the screenshot, not on the screen. Steps can't click inside it.

## Coverage

The explorer measures, with V8's block coverage, which parts of the app's JavaScript ran during
the session: every file the page loaded from `web/`, apart from `web/vendor/`. It reads the
counts after every step, and before `back`, `forward` and `reload` leave the page. A reading
that the page doesn't give within 5 seconds, as when a browser dialog has paused it, isn't
withdrawn: it is counted when it comes, and the explorer asks for no other reading until then.

When the page reloads or leaves on its own, as the app's Try again buttons make it do, what ran
since the last reading is lost, because Chromium gives the new document a fresh frame and the
counts start again with it. The step's observation then says `The page reloaded or left on its
own; code that ran in it since the last reading isn't counted.`, and the report starts by saying
how many times it happened, as some of what it lists as never ran did run.

```sh
python3 tests/explore/explore.py coverage
```

prints the report so far. While a browser dialog is waiting, the page can't give a new
reading, so the report's first line says that the newest reading waits for the dialog's answer.
When a reading still hasn't come after 5 seconds, the first line says that instead.

```
web/core/composer.js: 74% of 307 lines (228 covered, 9 partly)
  functions that never ran: removeAttachment (141–154), discardOnCloseRequest (233–236)
  blocks that never ran: 258–259, 275–281
web/core/dom.js: 100% of 42 lines (42 covered, 0 partly)
...
Total: 68% of 3082 lines
```

- A line counts when it has more than whitespace, comments included. It is covered when all of
  it ran and partly covered when some of it ran; the percentage counts covered lines only.
- `functions that never ran` lists the functions never called, by name, `(anonymous)` for one
  without a name, with their lines: features the session never reached.
- `blocks that never ran` lists the lines that never ran inside functions that did: branches
  not taken, such as an `else`, an error's handling or an early return.

To plan a second session, read those lines in the file and work out what someone would do in the
app to make them run.

## stop

```sh
python3 tests/explore/explore.py stop
```

`stop` takes a last reading, writes the report to `tests/explore/output/coverage.txt` and, for
scripts that compare sessions, to `tests/explore/output/coverage.json`. That holds
`self_navigations`, how many times the page reloaded or left on its own, and under `files`, for
each file, the counted, covered, partly covered and uncovered line numbers and the functions and
blocks that never ran. It prints the report, then removes the session's containers and network.

If a browser dialog is waiting, `stop` dismisses it, as `answer no` does, lets the step that
opened it finish, counts the reading that was waiting for the page, if one was, and then takes
the last reading; the report's first line says so. When the
session doesn't answer within 60 seconds, `stop` says that it couldn't take the final report and
removes the session all the same.

## What a session runs

- Stalwart, in container `modestmail-explore-stalwart`, published on `127.0.0.1:28082`.
- The dev server, Chromium and the explorer's daemon, `tests/explore/inside.py`, in container
  `modestmail-explore-browser`, from the end-to-end tests' image. The dev server listens on port
  8000 inside that container only.
- Both on Docker network `modestmail-explore`.

These names and the port are the explorer's own, so a session can run while the dev server and
the end-to-end tests do. One session runs at a time.

`tests/explore/output/` holds the screenshots, `step-000.png` onwards, the dev server's log,
`serve.log`, and the coverage files. `tests/explore/coverage.py` turns V8's counts into the
report; its tests run with:

```sh
python3 -m unittest discover -s tests/explore -p 'test_*.py'
```
