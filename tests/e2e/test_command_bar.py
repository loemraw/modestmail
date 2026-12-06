"""The command bar: opening it, finding a command and running it, the core's commands and plugins'."""

import json
import re
import uuid

from playwright.sync_api import expect

import support
from test_plugins import PluginPageTestCase
from test_reading import (
    OFFSITE_AGENDA,
    OFFSITE_AGENDA_ROW,
    TRAIL_MAP,
    UNREAD_SEED_EMAILS,
    answer_with_one_pixel,
    change_thread_emails,
    hold_requests_for_thread,
    open_room_booking_as,
    wait_until,
)

THREAD = support.inbox_rows()[0].subject
# The commands listed while THREAD, one email without remote content, is open.
THREAD_COMMANDS = ["New message", "Go to Inbox", "Reply", "Reply all", "Forward", "Mark unread"]
NOTHING_MATCHES = "No commands match."
UNREAD = re.compile(r"\bis-unread\b")
REMOTE_IMAGES = ["https://images.example.com/first.png", "https://images.example.com/second.png"]
TRAIL_MAP_FILE = "07-trail-map.eml"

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


def email_with_a_remote_image(subject, message_id, image, replies_to=None):
    """A raw HTML email from Casey to the test account that shows image, from the web, and replies to
    the email whose Message-ID is replies_to, if given."""
    lines = [
        "From: Casey Test <casey@example.test>",
        f"To: Alice <{support.USER}>",
        f"Subject: {subject}",
        f"Message-ID: <{message_id}>",
    ]
    if replies_to is not None:
        lines += [f"In-Reply-To: <{replies_to}>", f"References: <{replies_to}>"]
    lines += [
        "MIME-Version: 1.0",
        "Content-Type: text/html; charset=utf-8",
        "",
        f'<p>Here it is.</p><p><img src="{image}" alt="Photo" width="20" height="20"></p>',
        "",
    ]
    return "\r\n".join(lines).encode("ascii")


def loaded_images(page):
    """The src of each loaded image in each email frame of the reader, as a list per frame."""
    return page.evaluate(
        """(selector) => [...document.querySelectorAll(selector)].map((frame) =>
            [...(frame.contentDocument?.images ?? [])]
                .filter((image) => image.complete && image.naturalWidth > 0)
                .map((image) => image.getAttribute("src")))""",
        support.FRAMES,
    )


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

    def point_below_the_bar(self):
        box = self.bar().bounding_box()
        height = self.page.viewport_size["height"]
        return box["x"] + box["width"] / 2, (box["y"] + box["height"] + height) / 2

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

    def option_attributes(self, count, active):
        """The attributes count options should have while the one at index active is active."""
        return [
            {
                "class": "mm-command is-active" if index == active else "mm-command",
                "id": f"mm-command-{index}",
                "role": "option",
                "aria-selected": "true" if index == active else "false",
            }
            for index in range(count)
        ]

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
        self.assertEqual(self.attributes(self.options()), self.option_attributes(len(THREAD_COMMANDS), active=0))

        self.page.keyboard.press("ArrowDown")

        self.assertEqual(self.attributes(self.options()), self.option_attributes(len(THREAD_COMMANDS), active=1))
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

    def test_without_sending_new_message_reply_reply_all_and_forward_arent_listed_and_the_commands_button_is_still_there(self):
        def without_submission(route):
            response = route.fetch()
            session = response.json()
            del session["capabilities"][support.JMAP_SUBMISSION]
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", without_submission)
        self.open_a_thread()
        expect(self.page.locator(".mm-compose")).to_have_count(0)

        self.page.locator(".mm-commands").click()

        expect(self.options()).to_have_text(["Go to Inbox", "Mark unread"])
        self.assertEqual(self.page_errors, [])

    def test_go_to_inbox_and_the_threads_commands_are_listed_only_while_a_thread_is_open(self):
        support.open_inbox(self.page)
        self.open_bar()
        expect(self.options()).to_have_text(["New message"])
        self.page.keyboard.press("Escape")
        expect(self.bar()).to_be_hidden()

        support.open_thread(self.page, THREAD)
        self.open_bar()

        expect(self.options()).to_have_text(THREAD_COMMANDS)
        self.assertEqual(self.page_errors, [])

    def test_the_arrow_keys_move_the_active_command_round_the_list_without_moving_the_caret(self):
        self.open_a_thread()
        self.open_bar()
        # A space matches every command, and gives the caret somewhere to move.
        self.page.keyboard.type(" ")
        expect(self.options()).to_have_text(THREAD_COMMANDS)
        caret = self.input().evaluate_handle("input => input")

        self.page.keyboard.press("Home")
        for index in [*range(1, len(THREAD_COMMANDS)), 0]:
            self.page.keyboard.press("ArrowDown")
            self.expect_active(THREAD_COMMANDS[index], index)
            self.assertEqual(caret.evaluate("input => input.selectionStart"), 0)
        self.page.keyboard.press("End")
        for index in reversed(range(len(THREAD_COMMANDS))):
            self.page.keyboard.press("ArrowUp")
            self.expect_active(THREAD_COMMANDS[index], index)
            self.assertEqual(caret.evaluate("input => input.selectionStart"), 1)
        self.assertEqual(self.page_errors, [])

    def test_typing_keeps_the_matching_commands_and_enter_runs_the_active_one(self):
        self.open_a_thread()
        self.open_bar()
        self.page.keyboard.press("ArrowDown")
        self.expect_active("Go to Inbox", 1)

        self.page.keyboard.type("n")
        expect(self.options()).to_have_text(["New message", "Go to Inbox", "Mark unread"])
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
        expect(self.options()).to_have_text(["New message", "Go to Inbox", "Mark unread"])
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

    def test_a_click_outside_the_bar_closes_it_and_focus_goes_back_to_where_it_was(self):
        support.open_inbox(self.page)
        row = self.page.locator(".mm-row").first
        row.focus()
        self.open_bar()
        x, y = self.point_below_the_bar()

        self.page.mouse.click(x, y)

        expect(self.bar()).to_be_hidden()
        expect(row).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_a_press_in_the_input_released_outside_the_bar_leaves_it_open(self):
        support.open_inbox(self.page)
        self.open_bar()
        x, y = self.point_below_the_bar()
        field = self.input().bounding_box()

        self.page.mouse.move(field["x"] + field["width"] / 2, field["y"] + field["height"] / 2)
        self.page.mouse.down()
        self.page.mouse.move(x, y)
        self.page.mouse.up()

        expect(self.bar()).to_be_visible()
        expect(self.input()).to_be_focused()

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


class ButtonCommandTests(CommandBarTestCase):
    """The core's commands that press a button of the page."""

    def run_from_the_bar(self, title):
        """Opens the bar, types title, and runs the command it makes active, which must be titled so."""
        self.open_bar()
        self.page.keyboard.type(title)
        self.expect_active(title, 0)
        self.page.keyboard.press("Enter")
        expect(self.bar()).to_be_hidden()

    def field(self, name):
        return self.composer().locator(f"[name={name}]")

    def expect_composer_title(self, title):
        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", title)
        expect(self.composer().locator(".mm-composer-title")).to_have_text(title)

    def open_the_offsite_agenda(self):
        """Opens the Offsite agenda thread, whose three emails each say something else, and returns
        the date the reader shows for its newest."""
        support.open_inbox(self.page)
        support.open_thread(self.page, OFFSITE_AGENDA_ROW)
        expect(self.page.locator(".mm-email")).to_have_count(3)
        return self.page.locator(".mm-email-date").last.text_content()

    def expect_a_reply_quoting_the_newest_offsite_agenda_email(self, date):
        expect(self.field("subject")).to_have_value(OFFSITE_AGENDA_ROW)
        expect(self.field("body")).to_have_value(
            re.compile(f"^\n\nOn {re.escape(date)}, Jordan Example <jordan@example\\.test> wrote:\n> Good idea, swapped\\.")
        )

    def import_a_thread_with_remote_content(self):
        """Imports into the Inbox a thread of two emails, each showing one of REMOTE_IMAGES, which
        the test destroys afterwards. Returns the thread's subject."""
        subject = f"Command bar test {uuid.uuid4()}"
        first = f"{uuid.uuid4()}@example.test"
        ids = [
            support.import_email(email_with_a_remote_image(subject, first, REMOTE_IMAGES[0])),
            support.import_email(
                email_with_a_remote_image(subject, f"{uuid.uuid4()}@example.test", REMOTE_IMAGES[1], replies_to=first)
            ),
        ]
        self.addCleanup(support.destroy_emails, ids)
        return subject

    def small_pages(self):
        """Asks for pages of the Inbox ten times smaller, so that the list has more to show."""

        def change(name, arguments):
            if name == "Email/query":
                arguments["limit"] //= 10

        support.change_jmap_requests(self.page, change)

    def test_reply_replies_to_the_threads_newest_email(self):
        date = self.open_the_offsite_agenda()

        self.run_from_the_bar("Reply")

        self.expect_composer_title("Reply")
        expect(self.field("to")).to_have_value("Jordan Example <jordan@example.test>")
        expect(self.field("cc")).to_have_value("")
        self.expect_a_reply_quoting_the_newest_offsite_agenda_email(date)
        self.assertEqual(self.page_errors, [])

    def test_reply_all_replies_to_everyone_on_the_threads_newest_email(self):
        date = self.open_the_offsite_agenda()

        self.run_from_the_bar("Reply all")

        self.expect_composer_title("Reply all")
        expect(self.field("to")).to_have_value("Jordan Example <jordan@example.test>, Casey Test <casey@example.test>")
        expect(self.field("cc")).to_have_value("")
        self.expect_a_reply_quoting_the_newest_offsite_agenda_email(date)
        self.assertEqual(self.page_errors, [])

    def test_forward_forwards_the_threads_newest_email(self):
        date = self.open_the_offsite_agenda()

        self.run_from_the_bar("Forward")

        self.expect_composer_title("Forward")
        expect(self.field("to")).to_have_value("")
        expect(self.field("subject")).to_have_value(f"Fwd: {OFFSITE_AGENDA_ROW}")
        expect(self.field("body")).to_have_value(
            re.compile(
                "^\n\n---------- Forwarded message ----------\n"
                "From: Jordan Example <jordan@example\\.test>\n"
                f"Date: {re.escape(date)}\n"
                f"Subject: {re.escape(OFFSITE_AGENDA_ROW)}\n"
                "To: [^\n]*\n\n"
                "Good idea, swapped\\."
            )
        )
        self.assertEqual(self.page_errors, [])

    def test_reply_replies_to_the_newest_email_that_can_be_shown(self):
        newest = support.seed_email_id(OFFSITE_AGENDA[-1])

        def break_the_newest(found):
            if found["id"] == newest:
                found["receivedAt"] = "not a date"

        change_thread_emails(self.page, break_the_newest)
        support.open_inbox(self.page)
        support.open_thread(self.page, OFFSITE_AGENDA_ROW)
        emails = self.page.locator(".mm-email")
        expect(emails).to_have_count(3)
        expect(emails.last.locator(".mm-email-problem")).to_have_count(1)
        date = emails.nth(1).locator(".mm-email-date").text_content()

        self.run_from_the_bar("Reply")

        self.expect_composer_title("Reply")
        expect(self.field("to")).to_have_value("Casey Test <casey@example.test>")
        expect(self.field("body")).to_have_value(
            re.compile(f"^\n\nOn {re.escape(date)}, Casey Test <casey@example\\.test> wrote:\n> Looks good to me\\.")
        )
        self.assertEqual(self.page_errors, [])

    def test_the_thread_commands_arent_listed_while_the_reader_is_loading_a_thread(self):
        self.open_a_thread()
        offsite_agenda = support.row_with_subject(self.page, OFFSITE_AGENDA_ROW)
        held = hold_requests_for_thread(self.page, offsite_agenda.get_attribute("data-thread-id"))
        offsite_agenda.locator(".mm-row").click()
        expect(self.page.locator(".mm-reader-note")).to_have_text("Loading…")
        wait_until(self.page, lambda: len(held) == 1)

        self.open_bar()

        expect(self.options()).to_have_text(["New message", "Go to Inbox"])
        self.page.keyboard.press("Escape")
        held.pop().continue_()
        expect(self.page.locator(".mm-email")).to_have_count(len(OFFSITE_AGENDA))
        self.open_bar()
        expect(self.options()).to_have_text(THREAD_COMMANDS)
        self.assertEqual(self.page_errors, [])

    def test_a_command_whose_button_is_gone_by_enter_runs_nothing(self):
        self.open_a_thread()
        self.open_bar()
        self.page.keyboard.type("Reply")
        self.expect_active("Reply", 0)

        self.page.evaluate("location.hash = ''")
        self.expect_thread_closed()
        self.page.keyboard.press("Enter")

        expect(self.bar()).to_be_hidden()
        self.page.wait_for_timeout(200)
        expect(self.composer()).to_have_count(0)
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_mark_unread_marks_the_thread_unread_and_goes_back_to_the_list(self):
        self.open_a_thread()
        item = support.row_with_subject(self.page, THREAD)
        expect(item).not_to_have_class(UNREAD)

        self.run_from_the_bar("Mark unread")

        self.expect_thread_closed()
        expect(item).to_have_class(UNREAD)
        expect(item.locator(".mm-row")).to_be_focused()
        self.assertEqual(self.page_errors, [])

    def test_mark_unread_isnt_listed_while_the_thread_is_being_marked_unread(self):
        self.restore_seed_seen_afterwards([TRAIL_MAP_FILE])
        held = []

        def hold_email_set(route):
            if "Email/set" in support.method_names(route.request):
                held.append(route)
            else:
                route.fallback()

        def abort_held():
            for route in held:
                route.abort()

        self.addCleanup(abort_held)
        self.page.route(support.JMAP_API, hold_email_set)
        support.open_inbox(self.page)
        support.open_thread(self.page, TRAIL_MAP)
        mark_unread = self.page.locator(".mm-mark-unread")
        mark_unread.click()
        expect(mark_unread).to_have_attribute("aria-disabled", "true")
        wait_until(self.page, lambda: len(held) == 1)

        self.open_bar()

        expect(self.options()).to_have_text(["New message", "Go to Inbox", "Reply", "Reply all", "Forward"])
        self.page.keyboard.press("Escape")
        held.pop().fallback()
        self.expect_thread_closed()
        expect(support.row_with_subject(self.page, TRAIL_MAP)).to_have_class(UNREAD)
        self.assertEqual(self.page_errors, [])

    def test_load_remote_content_is_listed_while_the_thread_has_some_and_loads_it_for_every_email(self):
        requested = []
        self.page.route("https://images.example.com/**", answer_with_one_pixel(requested))
        subject = self.import_a_thread_with_remote_content()
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)
        expect(self.page.locator(".mm-email")).to_have_count(2)
        expect(self.page.locator(".mm-load-images")).to_have_count(2)
        self.open_bar()
        expect(self.options()).to_have_text([*THREAD_COMMANDS, "Load remote content"])
        self.page.keyboard.press("Escape")
        expect(self.bar()).to_be_hidden()
        self.assertEqual(requested, [])

        self.run_from_the_bar("Load remote content")

        expect(self.page.locator(".mm-load-images")).to_have_count(0)
        wait_until(self.page, lambda: sorted(loaded_images(self.page)) == [[image] for image in REMOTE_IMAGES])
        self.assertEqual(sorted(requested), REMOTE_IMAGES)
        self.open_bar()
        expect(self.options()).to_have_text(THREAD_COMMANDS)
        self.assertEqual(self.page_errors, [])

    def test_show_more_is_listed_only_while_the_list_has_more_to_show(self):
        support.open_inbox(self.page)
        expect(self.page.locator(".mm-more")).to_have_count(0)
        self.open_bar()
        expect(self.options()).to_have_text(["New message"])

        self.small_pages()
        self.page.reload()
        expect(self.page.locator(".mm-more")).to_be_visible()
        self.open_bar()

        expect(self.options()).to_have_text(["New message", "Show more"])
        self.assertEqual(self.page_errors, [])

    def test_show_more_loads_the_next_threads_and_leaves_focus_on_the_button(self):
        self.small_pages()
        support.open_inbox(self.page)
        items = self.page.locator(".mm-item")
        shown = items.count()
        more = self.page.locator(".mm-more")
        expect(more).to_be_visible()
        self.page.locator(".mm-row").first.focus()

        self.run_from_the_bar("Show more")

        expect(items).to_have_count(2 * shown)
        expect(more).to_be_visible()
        expect(more).not_to_have_attribute("aria-disabled", "true")
        self.assertTrue(more.evaluate("button => document.activeElement === button"))
        self.assertEqual(self.page_errors, [])

    def test_show_more_isnt_listed_while_it_loads(self):
        self.small_pages()
        held = []
        queries = []

        def hold_the_second_query(route):
            if "Email/query" in support.method_names(route.request):
                queries.append(route.request)
                if len(queries) == 2:
                    held.append(route)
                    return
            route.fallback()

        self.page.route(support.JMAP_API, hold_the_second_query)
        support.open_inbox(self.page)
        items = self.page.locator(".mm-item")
        shown = items.count()
        more = self.page.locator(".mm-more")

        more.click()
        expect(more).to_have_attribute("aria-disabled", "true")
        self.open_bar()
        expect(self.options()).to_have_text(["New message"])
        self.page.keyboard.press("Escape")
        wait_until(self.page, lambda: len(held) == 1)
        held[0].fallback()

        expect(items).to_have_count(2 * shown)
        expect(more).not_to_have_attribute("aria-disabled", "true")
        self.open_bar()
        expect(self.options()).to_have_text(["New message", "Show more"])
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

    def test_a_plugin_runs_reply_only_while_a_thread_is_open(self):
        self.serve(["plugins/hello.js"], {"hello.js": SAYS_HELLO})
        support.open_inbox(self.page)

        self.assertIs(self.page.evaluate("window.helloApi.runCommand('reply')"), False)
        expect(self.composer()).to_have_count(0)
        support.open_thread(self.page, THREAD)
        self.assertIs(self.page.evaluate("window.helloApi.runCommand('reply')"), True)

        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        expect(self.composer().locator("[name=subject]")).to_have_value(f"Re: {THREAD}")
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
            {"id": "reply", "title": "Reply"},
            {"id": "reply-all", "title": "Reply all"},
            {"id": "forward", "title": "Forward"},
            {"id": "mark-unread", "title": "Mark unread"},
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

        support.turn_off_live_updates(self.page)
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


class CommandBarTouchTests(CommandBarTestCase):
    context_options = {"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True}

    def test_a_tap_outside_the_bar_closes_it_and_focus_goes_back_to_the_commands_button(self):
        support.open_inbox(self.page)
        button = self.page.locator(".mm-commands")
        button.tap()
        expect(self.input()).to_be_focused()
        x, y = self.point_below_the_bar()

        self.page.touchscreen.tap(x, y)

        expect(self.bar()).to_be_hidden()
        expect(button).to_be_focused()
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
