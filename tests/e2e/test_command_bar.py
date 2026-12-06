"""The command bar: opening it, finding a command and running it, the core's commands and plugins'."""

import json
import re

from playwright.sync_api import expect

import support
from test_plugins import PluginPageTestCase
from test_reading import UNREAD_SEED_EMAILS, open_room_booking_as

THREAD = support.inbox_rows()[0].subject
NOTHING_MATCHES = "No commands match."

# Keeps its API object in window.helloApi, for the test to call.
SAYS_HELLO = """
export default function (modestmail) {
  window.helloApi = modestmail;
  modestmail.addCommand({
    id: "hello.say-hello",
    title: "Say hello",
    run: () => {
      window.helloCount = (window.helloCount ?? 0) + 1;
    },
  });
}
"""

FAILS = """
export default function (modestmail) {
  modestmail.addCommand({
    id: "fails.at-once",
    title: "Fail at once",
    run: () => {
      throw new Error("No greeting configured.");
    },
  });
  modestmail.addCommand({
    id: "fails.later",
    title: "Fail later",
    run: async () => {
      throw new RangeError("Too many greetings.");
    },
  });
}
"""

FOCUSES_THE_FIRST_ROW = """
export default function (modestmail) {
  modestmail.addCommand({
    id: "rows.focus-first",
    title: "Focus the first row",
    run: () => document.querySelector(".mm-row").focus(),
  });
}
"""

ADDS_A_COMMAND_WITHOUT_A_TITLE = """
export default function (modestmail) {
  modestmail.addCommand({ id: "no-title.command", title: "  ", run: () => {} });
}
"""

TAKES_A_CORE_ID = """
export default function (modestmail) {
  modestmail.addCommand({ id: "new-message", title: "My new message", run: () => {} });
}
"""

# Its command is available once the test sets window.laterAvailable.
AVAILABLE_LATER = """
export default function (modestmail) {
  modestmail.addCommand({
    id: "later.show",
    title: "Show later",
    isAvailable: () => window.laterAvailable === true,
    run: () => {},
  });
}
"""

# Records every keydown's key in window.seenKeys, and prevents, in the capture phase, each one
# whose key the test puts in window.keysToOwn, recording it in window.ownedKeys.
OWNS_KEYS = """
export default function () {
  window.keysToOwn = [];
  window.ownedKeys = [];
  window.seenKeys = [];
  document.addEventListener("keydown", (event) => {
    window.seenKeys.push(event.key);
    if (window.keysToOwn.includes(event.key)) {
      event.preventDefault();
      window.ownedKeys.push(event.key);
    }
  }, { capture: true });
}
"""


def adds_commands(count):
    """A plugin that adds count commands, named Command 1 and so on."""
    return f"""
export default function (modestmail) {{
  for (let number = 1; number <= {count}; number += 1) {{
    modestmail.addCommand({{ id: `many.command-${{number}}`, title: `Command ${{number}}`, run: () => {{}} }});
  }}
}}
"""


class CommandBarTestCase(PluginPageTestCase):
    """Every test gives the seed's unread emails back their $seen keyword."""

    def setUp(self):
        super().setUp()
        self.restore_seed_seen_afterwards(UNREAD_SEED_EMAILS)

    def bar(self):
        return self.page.locator(".mm-command-bar")

    def input(self):
        return self.page.locator(".mm-command-input")

    def options(self):
        return self.page.get_by_role("option")

    def active(self):
        return self.page.get_by_role("option", selected=True)

    def composer(self):
        return self.page.locator(".mm-composer")

    def open_bar(self):
        self.page.keyboard.press("Control+k")
        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()

    def open_a_thread(self):
        support.open_inbox(self.page)
        support.open_thread(self.page, THREAD)

    def expect_active(self, title, index):
        expect(self.active()).to_have_text(title)
        expect(self.page.locator(".mm-command.is-active")).to_have_text([title])
        expect(self.input()).to_have_attribute("aria-activedescendant", f"mm-command-{index}")

    def attributes(self, locator):
        """The attributes of each element the locator finds, as a dict per element."""
        return locator.evaluate_all(
            "elements => elements.map(element => Object.fromEntries("
            "element.getAttributeNames().map(name => [name, element.getAttribute(name)])))"
        )

    def click_into_the_email(self):
        """Clicks the first email's body, so that focus is in its frame."""
        self.page.frame_locator(support.FRAMES).first.locator("body").click()
        self.assertEqual(self.page.evaluate("document.activeElement.className"), "mm-email-body")

    def expect_thread_closed(self):
        expect(self.page.locator(".mm-app")).not_to_have_class(re.compile(r"\bis-reading\b"))
        expect(self.page.locator(".mm-thread")).to_have_count(0)
        expect(self.page.locator(".mm-item.is-selected")).to_have_count(0)


class CommandBarTests(CommandBarTestCase):
    def test_control_k_opens_the_bar_with_the_input_focused_and_closes_it_again(self):
        support.open_inbox(self.page)
        self.page.evaluate("document.addEventListener('keydown', (event) => { window.keptByThePage = event.defaultPrevented; })")
        expect(self.bar()).to_have_count(0)

        self.page.keyboard.press("Control+k")

        expect(self.bar()).to_be_visible()
        self.assertTrue(self.bar().evaluate("bar => bar === document.body.lastElementChild && bar.matches(':modal')"))
        self.assertTrue(self.page.evaluate("window.keptByThePage"))
        expect(self.input()).to_be_focused()
        expect(self.input()).to_have_value("")
        expect(self.page.get_by_role("combobox", name="Command")).to_be_focused()
        expect(self.page.get_by_role("listbox", name="Commands")).to_be_visible()
        expect(self.options()).to_have_text(["New message"])
        self.expect_active("New message", 0)
        expect(self.page.locator(".mm-command-none")).to_have_count(0)

        self.page.keyboard.press("Control+k")

        expect(self.bar()).to_be_hidden()
        self.assertEqual(self.page_errors, [])

    def test_the_bar_has_the_documented_markup(self):
        self.open_a_thread()
        self.open_bar()

        self.assertEqual(self.attributes(self.bar()), [{"class": "mm-command-bar", "aria-label": "Commands", "open": ""}])
        self.assertEqual(self.attributes(self.input()), [{
            "class": "mm-command-input",
            "type": "text",
            "role": "combobox",
            "aria-expanded": "true",
            "aria-controls": "mm-command-list",
            "aria-autocomplete": "list",
            "aria-activedescendant": "mm-command-0",
            "placeholder": "Type a command",
            "autocomplete": "off",
            "aria-label": "Command",
        }])
        self.assertEqual(self.attributes(self.page.locator(".mm-command-list")), [{
            "class": "mm-command-list",
            "id": "mm-command-list",
            "role": "listbox",
            "aria-label": "Commands",
            "tabindex": "-1",
        }])
        self.assertEqual(self.attributes(self.options()), [
            {"class": "mm-command is-active", "id": "mm-command-0", "role": "option", "aria-selected": "true"},
            {"class": "mm-command", "id": "mm-command-1", "role": "option", "aria-selected": "false"},
        ])

        self.page.keyboard.press("ArrowDown")

        self.assertEqual(self.attributes(self.options()), [
            {"class": "mm-command", "id": "mm-command-0", "role": "option", "aria-selected": "false"},
            {"class": "mm-command is-active", "id": "mm-command-1", "role": "option", "aria-selected": "true"},
        ])
        expect(self.input()).to_have_attribute("aria-activedescendant", "mm-command-1")
        self.assertEqual(self.page_errors, [])

    def test_control_k_with_caps_lock_toggles_the_bar(self):
        support.open_inbox(self.page)
        self.page.evaluate(
            "document.addEventListener('keydown', (event) => (window.keys ??= []).push([event.key, event.shiftKey]), true)"
        )

        self.page.keyboard.press("Control+K")
        expect(self.bar()).to_be_visible()
        self.page.keyboard.press("Meta+K")
        expect(self.bar()).to_be_hidden()

        self.assertEqual([key for key in self.page.evaluate("window.keys") if key[0] == "K"], [["K", False], ["K", False]])
        self.assertEqual(self.page_errors, [])

    def test_meta_k_opens_the_bar_emptied_and_closes_it_again(self):
        support.open_inbox(self.page)

        self.page.keyboard.press("Meta+k")
        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()
        self.page.keyboard.type("zzz")
        expect(self.options()).to_have_count(0)
        self.page.keyboard.press("Meta+k")
        expect(self.bar()).to_be_hidden()
        self.page.keyboard.press("Meta+k")

        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()
        expect(self.input()).to_have_value("")
        expect(self.options()).to_have_text(["New message"])
        self.assertEqual(self.page_errors, [])

    def test_k_with_shift_or_alt_doesnt_open_the_bar(self):
        support.open_inbox(self.page)

        for keys in ("Control+Shift+K", "Control+Alt+k", "Meta+Shift+K", "Meta+Alt+k", "k"):
            self.page.keyboard.press(keys)
            expect(self.bar()).to_be_hidden()
        self.assertEqual(self.page_errors, [])

    def test_the_commands_button_sits_in_the_header_and_opens_the_bar(self):
        support.open_inbox(self.page)
        header = self.page.locator(".mm-header > *").evaluate_all("parts => parts.map(part => part.className)")
        self.assertEqual(header, ["mm-title", "mm-compose", "mm-commands", "mm-account"])
        button = self.page.locator(".mm-commands")
        expect(button).to_have_text("Commands")
        expect(button).to_have_attribute("aria-keyshortcuts", "Control+K Meta+K")

        button.click()

        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()
        expect(self.options()).to_have_text(["New message"])
        self.assertEqual(self.page_errors, [])

    def test_without_sending_new_message_isnt_listed_and_the_commands_button_is_still_there(self):
        def without_submission(route):
            response = route.fetch()
            session = response.json()
            del session["capabilities"][support.JMAP_SUBMISSION]
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", without_submission)
        self.open_a_thread()
        expect(self.page.locator(".mm-compose")).to_have_count(0)

        self.page.locator(".mm-commands").click()

        expect(self.options()).to_have_text(["Go to Inbox"])
        self.assertEqual(self.page_errors, [])

    def test_go_to_inbox_is_listed_only_while_a_thread_is_open(self):
        support.open_inbox(self.page)
        self.open_bar()
        expect(self.options()).to_have_text(["New message"])
        self.page.keyboard.press("Escape")
        expect(self.bar()).to_be_hidden()

        support.open_thread(self.page, THREAD)
        self.open_bar()

        expect(self.options()).to_have_text(["New message", "Go to Inbox"])
        self.assertEqual(self.page_errors, [])

    def test_the_arrow_keys_move_the_active_command_round_the_list_without_moving_the_caret(self):
        self.open_a_thread()
        self.open_bar()
        # A space matches every command, and gives the caret somewhere to move.
        self.page.keyboard.type(" ")
        expect(self.options()).to_have_text(["New message", "Go to Inbox"])
        caret = self.input().evaluate_handle("input => input")

        self.page.keyboard.press("Home")
        for key, title, index in (("ArrowDown", "Go to Inbox", 1), ("ArrowDown", "New message", 0)):
            self.page.keyboard.press(key)
            self.expect_active(title, index)
            self.assertEqual(caret.evaluate("input => input.selectionStart"), 0)
        self.page.keyboard.press("End")
        for key, title, index in (("ArrowUp", "Go to Inbox", 1), ("ArrowUp", "New message", 0)):
            self.page.keyboard.press(key)
            self.expect_active(title, index)
            self.assertEqual(caret.evaluate("input => input.selectionStart"), 1)
        self.assertEqual(self.page_errors, [])

    def test_typing_keeps_the_matching_commands_and_enter_runs_the_active_one(self):
        self.open_a_thread()
        self.open_bar()
        self.page.keyboard.press("ArrowDown")
        self.expect_active("Go to Inbox", 1)

        self.page.keyboard.type("n")
        expect(self.options()).to_have_text(["New message", "Go to Inbox"])
        self.expect_active("New message", 0)
        self.input().fill("inb")
        expect(self.options()).to_have_text(["Go to Inbox"])
        self.expect_active("Go to Inbox", 0)
        self.page.keyboard.press("Enter")

        expect(self.bar()).to_be_hidden()
        self.expect_thread_closed()
        self.assertEqual(self.page_errors, [])

    def test_the_pointer_makes_the_command_under_it_active(self):
        self.open_a_thread()
        self.open_bar()

        self.options().nth(1).hover()
        self.expect_active("Go to Inbox", 1)
        self.options().nth(0).hover()
        self.expect_active("New message", 0)
        self.assertEqual(self.page_errors, [])

    def test_clicking_new_message_closes_the_bar_and_opens_the_composer(self):
        support.open_inbox(self.page)
        self.open_bar()

        self.options().filter(has_text="New message").click()

        expect(self.bar()).to_be_hidden()
        expect(self.composer()).to_be_visible()
        expect(self.composer().locator("[name=to]")).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_clicking_go_to_inbox_closes_the_thread(self):
        self.open_a_thread()
        self.open_bar()

        self.options().filter(has_text="Go to Inbox").click()

        expect(self.bar()).to_be_hidden()
        self.expect_thread_closed()
        self.assertEqual(self.page_errors, [])

    def test_a_click_runs_the_clicked_command_even_when_another_is_active(self):
        self.open_a_thread()
        self.open_bar()
        self.expect_active("New message", 0)

        self.options().nth(1).dispatch_event("click")

        expect(self.bar()).to_be_hidden()
        self.expect_thread_closed()
        expect(self.composer()).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_after_a_click_on_the_bars_padding_typing_the_arrows_and_enter_still_work(self):
        self.open_a_thread()
        self.open_bar()

        self.bar().click(position={"x": 5, "y": 5})

        expect(self.input()).to_be_focused()
        self.page.keyboard.type("n")
        expect(self.input()).to_have_value("n")
        expect(self.options()).to_have_text(["New message", "Go to Inbox"])
        self.page.keyboard.press("ArrowDown")
        self.expect_active("Go to Inbox", 1)
        self.page.keyboard.press("Enter")
        expect(self.bar()).to_be_hidden()
        self.expect_thread_closed()
        self.assertEqual(self.page_errors, [])

    def test_after_a_click_on_no_commands_match_backspace_edits_the_input(self):
        support.open_inbox(self.page)
        self.open_bar()
        self.page.keyboard.type("zzz")

        self.page.locator(".mm-command-none").click()
        self.page.keyboard.press("Backspace")

        expect(self.input()).to_be_focused()
        expect(self.input()).to_have_value("zz")
        self.assertEqual(self.page_errors, [])

    def test_pressing_a_command_and_releasing_on_the_input_runs_nothing(self):
        self.open_a_thread()
        self.open_bar()
        command = self.options().nth(1).bounding_box()
        field = self.input().bounding_box()

        self.page.mouse.move(command["x"] + command["width"] / 2, command["y"] + command["height"] / 2)
        self.page.mouse.down()
        self.page.mouse.move(field["x"] + field["width"] / 2, field["y"] + field["height"] / 2, steps=5)
        self.page.mouse.up()

        self.page.wait_for_timeout(200)
        expect(self.bar()).to_be_visible()
        expect(self.page.locator(".mm-app")).to_have_class(re.compile(r"\bis-reading\b"))
        expect(self.composer()).to_have_count(0)
        expect(self.input()).to_be_focused()
        self.page.keyboard.type("inb")
        expect(self.input()).to_have_value("inb")
        expect(self.options()).to_have_text(["Go to Inbox"])
        self.assertEqual(self.page_errors, [])

    def test_a_press_on_the_lists_own_padding_goes_ahead_and_typing_still_filters(self):
        support.open_inbox(self.page)
        # The default theme gives the list no padding of its own; another theme may.
        self.page.add_style_tag(content=".mm-command-list { padding-bottom: 2rem; }")
        self.page.evaluate(
            """() => {
                window.listPresses = [];
                window.addEventListener("mousedown", (event) => {
                    if (event.target.classList.contains("mm-command-list")) {
                        window.listPresses.push(event.defaultPrevented);
                    }
                });
            }"""
        )
        self.open_bar()
        commands = self.page.locator(".mm-command-list")
        box = commands.bounding_box()

        commands.click(position={"x": box["width"] / 2, "y": box["height"] - 8})

        self.assertEqual(self.page.evaluate("window.listPresses"), [False])
        expect(self.input()).to_be_focused()
        self.page.keyboard.type("new")
        expect(self.input()).to_have_value("new")
        expect(self.options()).to_have_text(["New message"])
        expect(self.bar()).to_be_visible()
        expect(self.composer()).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_tab_doesnt_put_focus_on_a_long_list(self):
        self.serve(["plugins/many.js"], {"many.js": adds_commands(40)})
        support.open_inbox(self.page)
        self.open_bar()
        commands = self.page.locator(".mm-command-list")
        self.assertTrue(commands.evaluate("list => list.scrollHeight > list.clientHeight"))

        self.page.keyboard.press("Tab")
        expect(commands).not_to_be_focused()
        self.page.keyboard.press("Shift+Tab")
        expect(commands).not_to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_control_k_opens_the_bar_while_focus_is_in_an_email(self):
        self.open_a_thread()
        self.click_into_the_email()

        self.page.keyboard.press("Control+k")

        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_a_screen_in_the_apps_place_closes_the_bar_and_control_k_does_nothing_over_it(self):
        support.open_inbox(self.page)
        thread_id = self.page.locator(".mm-item").first.get_attribute("data-thread-id")
        self.page.route(
            support.JMAP_API,
            lambda route: route.fulfill(status=401) if route.request.method == "POST" else route.fallback(),
        )
        self.open_bar()

        self.page.evaluate("(id) => { location.hash = `#thread=${encodeURIComponent(id)}`; }", thread_id)

        expect(self.page.locator(".mm-screen h1")).to_have_text("The mail server refused the request")
        expect(self.bar()).to_be_hidden()
        self.page.keyboard.press("Control+k")
        expect(self.bar()).to_be_hidden()
        expect(self.page.locator(".mm-commands")).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_escape_closes_the_bar_and_focus_goes_back_to_where_it_was(self):
        support.open_inbox(self.page)
        row = self.page.locator(".mm-row").first
        row.focus()
        self.open_bar()

        self.page.keyboard.press("Escape")

        expect(self.bar()).to_be_hidden()
        expect(row).to_be_focused()

        button = self.page.locator(".mm-commands")
        button.click()
        expect(self.input()).to_be_focused()
        self.page.keyboard.press("Escape")

        expect(self.bar()).to_be_hidden()
        expect(button).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_nothing_matching_says_so_and_enter_runs_nothing(self):
        support.open_inbox(self.page)
        self.open_bar()

        self.page.keyboard.type("zzz")

        expect(self.options()).to_have_count(0)
        expect(self.page.locator(".mm-command-list")).to_be_attached()
        expect(self.page.locator(".mm-command-none")).to_have_text(NOTHING_MATCHES)
        expect(self.page.locator(".mm-command-none")).to_be_visible()
        expect(self.input()).not_to_have_attribute("aria-activedescendant", re.compile(".*"))
        self.page.keyboard.press("Enter")
        expect(self.bar()).to_be_visible()
        expect(self.composer()).to_have_count(0)

        self.input().fill("")

        expect(self.page.locator(".mm-command-none")).to_have_count(0)
        expect(self.options()).to_have_text(["New message"])
        self.expect_active("New message", 0)
        self.assertEqual(self.page_errors, [])

    def test_control_k_does_nothing_while_the_composer_is_open(self):
        support.open_inbox(self.page)
        self.page.locator(".mm-compose").click()
        to = self.composer().locator("[name=to]")
        expect(to).to_be_focused()

        self.page.keyboard.press("Control+k")

        expect(self.bar()).to_be_hidden()
        expect(self.composer()).to_be_visible()
        expect(to).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_a_long_list_scrolls_within_the_bar_and_follows_the_active_command(self):
        self.serve(["plugins/many.js"], {"many.js": adds_commands(40)})
        support.open_inbox(self.page)
        self.open_bar()
        expect(self.options()).to_have_count(41)

        bar = self.bar().bounding_box()
        viewport = self.page.viewport_size
        self.assertEqual(bar["width"], 36 * 16)
        self.assertAlmostEqual(bar["y"], viewport["height"] * 0.1, delta=1)
        self.assertAlmostEqual(bar["height"], viewport["height"] * 0.8, delta=1)
        expect(self.input()).to_be_in_viewport()
        self.assertTrue(
            self.page.locator(".mm-command-list").evaluate("list => list.scrollHeight > list.clientHeight")
        )
        self.page.keyboard.press("ArrowUp")

        self.expect_active("Command 40", 40)
        expect(self.options().last).to_be_in_viewport()
        expect(self.input()).to_be_in_viewport()
        self.assertEqual(self.page_errors, [])


class PluginCommandTests(CommandBarTestCase):
    def test_a_plugins_command_is_listed_after_the_cores_and_runs(self):
        self.serve(["plugins/hello.js"], {"hello.js": SAYS_HELLO})
        support.open_inbox(self.page)
        self.open_bar()
        expect(self.options()).to_have_text(["New message", "Say hello"])

        self.page.keyboard.type("hello")
        self.page.keyboard.press("Enter")

        expect(self.bar()).to_be_hidden()
        self.assertEqual(self.page.evaluate("window.helloCount"), 1)
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_focus_a_command_moves_stays_where_it_put_it(self):
        self.serve(["plugins/rows.js"], {"rows.js": FOCUSES_THE_FIRST_ROW})
        support.open_inbox(self.page)
        self.page.locator(".mm-commands").click()
        expect(self.input()).to_be_focused()

        self.page.keyboard.type("first row")
        self.page.keyboard.press("Enter")

        expect(self.bar()).to_be_hidden()
        self.page.wait_for_timeout(200)
        expect(self.page.locator(".mm-row").first).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_typing_matches_only_the_commands_available_when_the_bar_opened(self):
        self.serve(["plugins/later.js"], {"later.js": AVAILABLE_LATER})
        support.open_inbox(self.page)
        self.open_bar()
        expect(self.options()).to_have_text(["New message"])

        self.page.evaluate("window.laterAvailable = true")
        self.page.keyboard.type("later")
        expect(self.page.locator(".mm-command-none")).to_be_visible()
        self.input().fill("")
        expect(self.options()).to_have_text(["New message"])

        self.page.keyboard.press("Escape")
        self.open_bar()
        expect(self.options()).to_have_text(["New message", "Show later"])
        self.page.keyboard.type("later")
        expect(self.options()).to_have_text(["Show later"])
        self.assertEqual(self.page_errors, [])

    def test_a_command_that_throws_or_rejects_is_named_in_a_notice(self):
        self.serve(["plugins/fails.js"], {"fails.js": FAILS})
        support.open_inbox(self.page)

        for query in ("at once", "later"):
            self.open_bar()
            self.page.keyboard.type(query)
            self.page.keyboard.press("Enter")
            expect(self.bar()).to_be_hidden()

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            'The command "Fail at once" failed: No greeting configured.',
            'The command "Fail later" failed: Too many greetings.',
        ])
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_whose_command_has_no_title_is_named_and_the_others_still_start(self):
        self.serve(
            ["plugins/no-title.js", "plugins/hello.js"],
            {"no-title.js": ADDS_A_COMMAND_WITHOUT_A_TITLE, "hello.js": SAYS_HELLO},
        )
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            "The plugin plugins/no-title.js didn't start: addCommand needs a title: a string that isn't empty.",
        ])
        self.open_bar()
        expect(self.options()).to_have_text(["New message", "Say hello"])
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_whose_command_id_is_taken_is_named_and_the_others_still_start(self):
        self.serve(
            ["plugins/takes-a-core-id.js", "plugins/hello.js"],
            {"takes-a-core-id.js": TAKES_A_CORE_ID, "hello.js": SAYS_HELLO},
        )
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            'The plugin plugins/takes-a-core-id.js didn\'t start: addCommand\'s id "new-message" is already taken by another command.',
        ])
        self.open_bar()
        expect(self.options()).to_have_text(["New message", "Say hello"])
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_runs_a_core_command_by_its_id(self):
        self.serve(["plugins/hello.js"], {"hello.js": SAYS_HELLO})
        self.open_a_thread()

        self.assertIs(self.page.evaluate("window.helloApi.runCommand('go-to-inbox')"), True)

        self.expect_thread_closed()
        self.assertEqual(self.page_errors, [])

    def test_run_command_returns_false_and_runs_nothing_for_an_unknown_or_unavailable_id(self):
        self.serve(["plugins/hello.js"], {"hello.js": SAYS_HELLO})
        support.open_inbox(self.page)
        address = self.page.url

        self.assertIs(self.page.evaluate("window.helloApi.runCommand('go-to-inbox')"), False)
        self.assertIs(self.page.evaluate("window.helloApi.runCommand('hello.say-goodbye')"), False)
        self.assertIs(self.page.evaluate("window.helloApi.runCommand('Say hello')"), False)

        self.assertEqual(self.page.url, address)
        self.assertIsNone(self.page.evaluate("window.helloCount"))
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        self.assertIs(self.page.evaluate("window.helloApi.runCommand('hello.say-hello')"), True)
        self.assertEqual(self.page.evaluate("window.helloCount"), 1)
        self.assertEqual(self.page_errors, [])

    def test_commands_lists_the_ids_and_titles_of_the_available_commands(self):
        self.serve(["plugins/hello.js"], {"hello.js": SAYS_HELLO})
        support.open_inbox(self.page)

        self.assertEqual(self.page.evaluate("window.helloApi.commands()"), [
            {"id": "new-message", "title": "New message"},
            {"id": "hello.say-hello", "title": "Say hello"},
        ])
        support.open_thread(self.page, THREAD)
        self.assertEqual(self.page.evaluate("window.helloApi.commands()"), [
            {"id": "new-message", "title": "New message"},
            {"id": "go-to-inbox", "title": "Go to Inbox"},
            {"id": "hello.say-hello", "title": "Say hello"},
        ])
        self.assertEqual(self.page_errors, [])

    def test_a_command_run_by_a_plugin_that_throws_is_named_in_a_notice(self):
        self.serve(["plugins/fails.js", "plugins/hello.js"], {"fails.js": FAILS, "hello.js": SAYS_HELLO})
        support.open_inbox(self.page)

        self.assertIs(self.page.evaluate("window.helloApi.runCommand('fails.later')"), True)

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            'The command "Fail later" failed: Too many greetings.',
        ])
        self.assertEqual(self.page_errors, [])


class KeyOwningPluginTests(CommandBarTestCase):
    def setUp(self):
        super().setUp()
        self.serve(["plugins/owns-keys.js"], {"owns-keys.js": OWNS_KEYS})

    def own_keys(self, *keys):
        self.page.evaluate("(keys) => { window.keysToOwn = keys; }", list(keys))

    def owned_keys(self):
        return self.page.evaluate("window.ownedKeys")

    def test_a_plugin_that_prevents_control_k_in_the_capture_phase_keeps_the_bar_closed(self):
        support.open_inbox(self.page)
        self.own_keys("k")

        for keys in ("Control+k", "Meta+k"):
            self.page.keyboard.press(keys)
            expect(self.bar()).to_be_hidden()

        self.assertEqual(self.owned_keys(), ["k", "k"])
        self.own_keys()
        self.open_bar()
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_that_prevents_control_k_owns_it_while_focus_is_in_an_email(self):
        self.open_a_thread()
        self.page.evaluate(
            """(selector) => {
                const frameWindow = document.querySelector(selector).contentWindow;
                frameWindow.addEventListener("keydown", (event) => {
                    if (event.key === "k") {
                        window.originalPrevented = event.defaultPrevented;
                    }
                });
            }""",
            support.FRAMES,
        )
        self.own_keys("k")
        self.click_into_the_email()

        self.page.keyboard.press("Control+k")

        expect(self.bar()).to_be_hidden()
        self.assertEqual(self.owned_keys(), ["k"])
        self.assertIs(self.page.evaluate("window.originalPrevented"), True)
        self.own_keys()
        self.page.keyboard.press("Control+k")
        expect(self.bar()).to_be_visible()
        self.assertEqual(self.page_errors, [])

    def test_typing_in_a_field_inside_an_email_stays_in_the_email(self):
        open_room_booking_as(self.page, '<p class="before">Leave a note:</p><p><input name="note"></p>')
        self.own_keys("e")
        email = self.page.frame_locator(support.FRAMES).first
        field = email.locator("input")

        field.click()
        self.page.keyboard.type("hello there")

        expect(field).to_have_value("hello there")
        self.assertEqual(self.owned_keys(), [])
        self.assertEqual(self.page.evaluate("window.seenKeys"), [])
        email.locator(".before").click()
        self.page.keyboard.press("Control+k")
        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_that_prevents_keys_in_the_capture_phase_keeps_them_from_the_bar(self):
        self.open_a_thread()
        self.open_bar()
        self.own_keys("ArrowDown", "ArrowUp", "Enter", "Escape")

        for key in ("ArrowDown", "ArrowUp", "Enter", "Escape"):
            self.page.keyboard.press(key)

        expect(self.bar()).to_be_visible()
        self.expect_active("New message", 0)
        expect(self.composer()).to_have_count(0)
        self.assertEqual(self.owned_keys(), ["ArrowDown", "ArrowUp", "Enter", "Escape"])
        self.own_keys()
        self.page.keyboard.press("ArrowDown")
        self.expect_active("Go to Inbox", 1)
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_that_prevents_control_enter_keeps_the_composer_from_sending(self):
        posts = []

        def record_and_stop_sending(route):
            if route.request.method != "POST":
                route.fallback()
                return
            posts.append(route.request.post_data)
            if "Email/set" in route.request.post_data:
                route.abort()
            else:
                route.fallback()

        support.open_inbox(self.page)
        self.page.route(support.JMAP_API, record_and_stop_sending)
        self.page.locator(".mm-compose").click()
        composer = self.composer()
        composer.locator("[name=to]").fill(support.USER)
        composer.locator("[name=subject]").fill("Not to be sent")
        composer.locator("[name=body]").fill("Kept by a plugin.")
        self.own_keys("Enter", "Escape")

        composer.locator("[name=body]").press("Control+Enter")
        self.page.keyboard.press("Escape")

        self.page.wait_for_timeout(500)
        self.assertEqual(posts, [])
        expect(composer).to_be_visible()
        expect(composer.locator(".mm-send")).to_have_text("Send")
        expect(composer.locator("[name=body]")).to_have_value("Kept by a plugin.")
        self.assertEqual(self.owned_keys(), ["Enter", "Escape"])
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_that_prevents_escape_keeps_the_composer_open_without_asking(self):
        questions = []

        def answer_no(dialog):
            questions.append(dialog.message)
            dialog.dismiss()

        self.page.on("dialog", answer_no)
        support.open_inbox(self.page)
        self.page.locator(".mm-compose").click()
        composer = self.composer()
        composer.locator("[name=body]").fill("Kept by a plugin.")
        self.own_keys("Escape")

        self.page.keyboard.press("Escape")

        expect(composer).to_be_visible()
        expect(composer.locator("[name=body]")).to_have_value("Kept by a plugin.")
        self.assertEqual(questions, [])
        self.assertEqual(self.owned_keys(), ["Escape"])
        self.own_keys()
        self.page.keyboard.press("Escape")
        expect(composer).to_be_visible()
        self.assertEqual(questions, ["Discard this message?"])
        self.assertEqual(self.page_errors, [])


class NarrowCommandBarTests(CommandBarTestCase):
    viewport = {"width": 390, "height": 760}
    context_options = {"viewport": viewport}

    def test_the_header_with_the_commands_button_and_the_bar_fit_a_narrow_screen(self):
        support.open_inbox(self.page)

        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), self.viewport["width"])
        for part in (".mm-title", ".mm-compose", ".mm-commands", ".mm-account"):
            box = self.page.locator(part).bounding_box()
            self.assertLessEqual(box["x"] + box["width"], self.viewport["width"], part)

        self.page.locator(".mm-commands").click()

        expect(self.bar()).to_be_visible()
        box = self.bar().bounding_box()
        self.assertEqual(box["width"], self.viewport["width"] - 2 * 16)
        self.assertAlmostEqual(box["x"], 16, delta=1)
        self.assertAlmostEqual(box["y"], self.viewport["height"] * 0.1, delta=1)
        self.assertLessEqual(box["y"] + box["height"], self.viewport["height"])
        self.assertEqual(self.page_errors, [])
