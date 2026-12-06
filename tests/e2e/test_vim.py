"""The vim plugin: its keys in the list and in an open thread, counts, the keys it leaves to the
page, its commands, and maps from its vimrc option."""

import json
import re

from playwright.sync_api import expect

import support
from test_reading import OFFSITE_AGENDA_ROW, UNREAD_SEED_EMAILS

VIM = "plugins/vim/vim.js"
ROWS = [row.subject for row in support.inbox_rows()]
# Read seed threads, so that opening them changes nothing on the server.
TRAIL_MAP = support.seed_subject("07-trail-map.eml")
WORKSHOP_RECAP = support.seed_subject("08-workshop-recap.eml")
LEASE_RENEWAL = support.seed_subject("09-lease-renewal.eml")
HOLIDAY_POTLUCK = support.seed_subject("17-holiday-potluck.eml")
BIKE_REPAIR = support.seed_subject("18-bike-repair.eml")
# The seed emails whose $seen keyword these tests may change: opening a thread marks its unread
# emails read, and U marks the trail map unread.
CHANGED_EMAILS = [*UNREAD_SEED_EMAILS, "01-package-pickup.eml", "07-trail-map.eml"]
READING = re.compile(r"\bis-reading\b")
SELECTED = re.compile(r"\bis-selected\b")
UNREAD = re.compile(r"\bis-unread\b")
# ,r waits for the rest of ,ra, then replies.
HELD_REPLY_VIMRC = "set timeoutlen=300\nnnoremap ,r :reply<CR>\nnnoremap ,ra :reply-all<CR>"
# Another plugin's field outside any dialog, and a command that focuses it.
FIELD_PLUGIN = """export default function setUp(modestmail) {
  const field = Object.assign(document.createElement("input"), { className: "field-of-another-plugin" });
  document.body.prepend(field);
  modestmail.addCommand({ id: "test.focus-field", title: "Focus the field", run: () => field.focus() });
}
"""


class VimTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors, and gives the seed's unread emails
    back their $seen keyword."""

    def setUp(self):
        super().setUp()
        self.restore_seed_seen_afterwards(CHANGED_EMAILS)

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def serve_vim(self, options=None, others=None):
        """Answers config.json with the vim plugin, given these options if any, and after it the
        plugins in others, by name, each served from plugins/<name>."""
        others = others or {}
        entry = VIM if options is None else {"module": VIM, "options": options}
        config = json.dumps({"plugins": [entry, *(f"plugins/{name}" for name in others)]})
        self.page.route(
            "**/config.json",
            lambda route: route.fulfill(status=200, content_type="application/json", body=config),
        )
        for name, module in others.items():
            self.page.route(f"**/plugins/{name}", self.answer_with(module))

    @staticmethod
    def answer_with(module):
        return lambda route: route.fulfill(status=200, content_type="text/javascript", body=module)

    def open_inbox(self, options=None, others=None):
        self.serve_vim(options, others)
        support.open_inbox(self.page)
        expect(self.page.locator(".mm-item")).to_have_count(len(ROWS))
        expect(self.page.locator(".mm-notice")).to_have_count(0)

    def open_thread(self, subject, options=None):
        self.open_inbox(options)
        support.open_thread(self.page, subject)

    def press(self, *keys):
        for key in keys:
            self.page.keyboard.press(key)

    def rows(self):
        return self.page.locator(".mm-list .mm-row")

    def expect_cursor_on(self, index):
        expect(self.rows().nth(index)).to_be_focused()

    def expect_selected(self, subject):
        expect(support.row_with_subject(self.page, subject)).to_have_class(SELECTED)
        expect(self.page.locator(".mm-thread-subject")).to_have_text(subject)

    def expect_list(self):
        expect(self.page.locator(".mm-app")).not_to_have_class(READING)
        expect(self.page.locator(".mm-item.is-selected")).to_have_count(0)

    def reader_scroll(self):
        return self.page.locator(".mm-reader").evaluate("reader => reader.scrollTop")

    def composer(self):
        return self.page.locator(".mm-composer")

    def bar(self):
        return self.page.locator(".mm-command-bar")

    def press_with_shift(self, key):
        self.page.keyboard.down("Shift")
        self.page.keyboard.press(key)
        self.page.keyboard.up("Shift")


class ListKeysTests(VimTestCase):
    def test_j_and_k_move_the_cursor_over_the_rows_by_their_count_and_stop_at_the_ends(self):
        self.open_inbox()

        self.press("j")
        self.expect_cursor_on(0)
        self.press("j")
        self.expect_cursor_on(1)
        self.press("3", "j")
        self.expect_cursor_on(4)
        self.press("k")
        self.expect_cursor_on(3)
        self.press("1", "0", "k")
        self.expect_cursor_on(0)
        self.press("9", "9", "j")
        self.expect_cursor_on(len(ROWS) - 1)
        self.press("j")
        self.expect_cursor_on(len(ROWS) - 1)

    def test_k_with_no_row_focused_focuses_the_first_row(self):
        self.open_inbox()

        self.press("5", "k")

        self.expect_cursor_on(0)

    def test_gg_and_g_go_to_the_first_and_last_rows_or_the_row_their_count_names(self):
        self.open_inbox()

        self.press("G")
        self.expect_cursor_on(len(ROWS) - 1)
        self.press("g", "g")
        self.expect_cursor_on(0)
        self.press("5", "G")
        self.expect_cursor_on(4)
        self.press("3", "g", "g")
        self.expect_cursor_on(2)
        self.press("9", "9", "G")
        self.expect_cursor_on(len(ROWS) - 1)

    def test_g_typed_with_shift_held_after_a_count_moves_the_cursor_to_that_row(self):
        self.open_inbox()

        self.press("5")
        self.press_with_shift("G")

        self.expect_cursor_on(4)

    def test_control_d_and_control_u_move_the_cursor_by_half_a_page_of_rows(self):
        self.open_inbox()
        half = self.page.evaluate(
            """() => {
                const pane = document.querySelector(".mm-list-pane");
                const row = document.querySelector(".mm-list .mm-row");
                return Math.max(1, Math.floor(pane.clientHeight / 2 / row.offsetHeight));
            }"""
        )
        self.assertLess(2 * half, len(ROWS))

        self.press("Control+d")
        self.expect_cursor_on(0)
        self.press("Control+d")
        self.expect_cursor_on(half)
        self.press("Control+u")
        self.expect_cursor_on(0)
        self.press("2", "Control+d")
        self.expect_cursor_on(2 * half)
        self.press("Control+u", "Control+u", "Control+u")
        self.expect_cursor_on(0)

    def test_moving_the_cursor_below_the_list_scrolls_it_just_far_enough_to_show_the_row(self):
        self.open_inbox()
        index = self.page.evaluate(
            """() => {
                const pane = document.querySelector(".mm-list-pane").getBoundingClientRect();
                const rows = [...document.querySelectorAll(".mm-list .mm-row")];
                return rows.findIndex((row) => row.getBoundingClientRect().bottom > pane.bottom);
            }"""
        )
        self.assertGreater(index, 0)

        self.press(*str(index + 1), "G")

        self.expect_cursor_on(index)
        row_bottom, pane_bottom = self.page.evaluate(
            """(index) => [
                document.querySelectorAll(".mm-list .mm-row")[index].getBoundingClientRect().bottom,
                document.querySelector(".mm-list-pane").getBoundingClientRect().bottom,
            ]""",
            index,
        )
        self.assertAlmostEqual(row_bottom, pane_bottom, delta=1)
        self.press("g", "g")
        expect(self.rows().first).to_be_in_viewport()

    def test_o_opens_the_cursors_row(self):
        self.open_inbox()

        self.press("5", "G", "o")

        self.expect_selected(ROWS[4])

    def test_o_with_no_row_focused_does_nothing(self):
        self.open_inbox()

        self.press("o")

        self.page.wait_for_timeout(200)
        self.expect_list()

    def test_enter_on_the_cursors_row_opens_it_as_usual(self):
        self.open_inbox()

        self.press("j", "j", "Enter")

        self.expect_selected(ROWS[1])

    def test_tab_moves_focus_as_usual(self):
        self.open_inbox()
        self.press("j")

        self.press("Tab")

        self.expect_cursor_on(1)

    def test_c_opens_the_composer_and_typing_j_in_its_to_field_types_a_j(self):
        self.open_inbox()

        self.press("c")

        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "New message")
        to = self.composer().locator("[name=to]")
        expect(to).to_be_focused()
        self.press("j", "3", "G", "g", "g", ":")
        expect(to).to_have_value("j3Ggg:")
        expect(self.bar()).to_have_count(0)

    def test_colon_opens_the_command_bar_and_typing_in_it_filters(self):
        self.open_inbox()

        self.press(":")

        expect(self.bar()).to_be_visible()
        expect(self.page.locator(".mm-command-input")).to_be_focused()
        self.page.keyboard.type("new")
        expect(self.page.locator(".mm-command-input")).to_have_value("new")
        expect(self.page.get_by_role("option")).to_have_text(["New message"])

    def test_control_k_still_opens_the_command_bar(self):
        self.open_inbox()
        self.press("g")

        self.press("Control+k")

        expect(self.bar()).to_be_visible()
        expect(self.page.locator(".mm-command-input")).to_be_focused()

    def test_a_thread_key_in_the_list_does_nothing(self):
        self.open_inbox()
        self.press("j")

        self.press("J", "u", "}")

        self.page.wait_for_timeout(200)
        self.expect_list()
        self.expect_cursor_on(0)

    def test_j_typed_in_a_field_outside_a_dialog_types_a_j_and_drops_a_waiting_g(self):
        self.open_inbox()
        self.press("j", "3", "j", "g")
        self.page.evaluate(
            """() => document.querySelector(".mm-list-pane").prepend(
                Object.assign(document.createElement("input"), { className: "field-of-another-plugin" }))"""
        )
        field = self.page.locator(".field-of-another-plugin")
        field.focus()

        self.press("j")

        expect(field).to_have_value("j")
        expect(field).to_be_focused()
        self.rows().nth(3).focus()
        self.press("g")
        self.page.wait_for_timeout(200)
        self.expect_cursor_on(3)
        self.press("g")
        self.expect_cursor_on(0)

    def test_a_key_another_listener_has_taken_is_left_alone_and_drops_a_waiting_g(self):
        self.open_inbox()
        self.press("j", "3", "j", "g")
        self.page.evaluate(
            """() => window.addEventListener(
                "keydown", (event) => event.key === "j" && event.preventDefault(), { capture: true })"""
        )

        self.press("j")

        self.page.wait_for_timeout(200)
        self.expect_cursor_on(3)
        self.press("g")
        self.page.wait_for_timeout(200)
        self.expect_cursor_on(3)
        self.press("g")
        self.expect_cursor_on(0)

    def test_a_key_pressed_during_a_composition_is_left_alone_and_drops_a_waiting_g(self):
        self.open_inbox()
        self.press("j", "3", "j", "g")

        # Chrome composes only in a field, where the plugin leaves every key alone anyway, so the
        # composing key is made here rather than with an input method.
        not_prevented = self.page.evaluate(
            """() => document.activeElement.dispatchEvent(
                new KeyboardEvent("keydown", { key: "j", isComposing: true, bubbles: true, cancelable: true }))"""
        )

        self.assertTrue(not_prevented)
        self.page.wait_for_timeout(200)
        self.expect_cursor_on(3)
        self.press("g")
        self.page.wait_for_timeout(200)
        self.expect_cursor_on(3)
        self.press("g")
        self.expect_cursor_on(0)


class ThreadKeysTests(VimTestCase):
    # Short enough that the Offsite agenda's three emails scroll in the reader.
    context_options = {"viewport": {"width": 1280, "height": 400}}

    def open_offsite_agenda(self):
        self.open_thread(OFFSITE_AGENDA_ROW)
        expect(self.page.locator(".mm-email")).to_have_count(3)

    def email_tops(self):
        """Each email's top, in px below the reader's top."""
        return self.page.locator(".mm-reader").evaluate(
            """(reader) => [...reader.querySelectorAll(".mm-email")].map(
                (email) => email.getBoundingClientRect().top - reader.getBoundingClientRect().top)"""
        )

    def test_j_and_k_scroll_the_reader_by_40px_times_their_count(self):
        self.open_offsite_agenda()
        self.assertEqual(self.reader_scroll(), 0)

        self.press("j")
        self.assertEqual(self.reader_scroll(), 40)
        self.press("3", "j")
        self.assertEqual(self.reader_scroll(), 160)
        self.press("k")
        self.assertEqual(self.reader_scroll(), 120)
        self.press("9", "k")
        self.assertEqual(self.reader_scroll(), 0)

    def test_j_pressed_in_an_email_scrolls_the_reader(self):
        self.open_offsite_agenda()
        # Clicking scrolls the email into view first.
        self.page.frame_locator(support.FRAMES).first.locator("body").click()
        before = self.reader_scroll()

        self.press("j")

        self.assertEqual(self.reader_scroll(), before + 40)

    def test_g_and_gg_scroll_the_reader_to_the_bottom_and_the_top(self):
        self.open_offsite_agenda()
        bottom = self.page.locator(".mm-reader").evaluate("reader => reader.scrollHeight - reader.clientHeight")
        self.assertGreater(bottom, 0)

        self.press("G")
        self.assertEqual(self.reader_scroll(), bottom)
        self.press("g", "g")
        self.assertEqual(self.reader_scroll(), 0)

    def test_control_d_and_control_u_scroll_the_reader_by_half_its_height(self):
        self.open_offsite_agenda()
        half = self.page.locator(".mm-reader").evaluate("reader => reader.clientHeight / 2")

        self.press("Control+d")
        self.assertAlmostEqual(self.reader_scroll(), half, delta=1)
        self.press("Control+u")
        self.assertEqual(self.reader_scroll(), 0)

    def test_braces_scroll_to_the_next_and_previous_email(self):
        self.open_offsite_agenda()
        self.assertGreater(self.email_tops()[0], 1)

        self.press("}")
        self.assertAlmostEqual(self.email_tops()[0], 0, delta=1)
        self.press("}")
        self.assertAlmostEqual(self.email_tops()[1], 0, delta=1)
        self.press("{")
        self.assertAlmostEqual(self.email_tops()[0], 0, delta=1)
        self.press("2", "}")
        self.assertAlmostEqual(self.email_tops()[2], 0, delta=1)
        self.press("9", "{")
        self.assertAlmostEqual(self.email_tops()[0], 0, delta=1)

    def test_o_while_reading_does_nothing(self):
        self.open_thread(TRAIL_MAP)
        self.press("Tab")

        self.press("o")

        self.page.wait_for_timeout(200)
        self.expect_selected(TRAIL_MAP)

    def test_shift_j_and_shift_k_open_the_next_and_previous_threads(self):
        self.open_thread(TRAIL_MAP)

        self.press("J")
        self.expect_selected(WORKSHOP_RECAP)
        self.press("K")
        self.expect_selected(TRAIL_MAP)
        self.press("2", "J")
        self.expect_selected(LEASE_RENEWAL)

    def test_shift_j_stops_at_the_last_thread(self):
        self.open_thread(HOLIDAY_POTLUCK)

        self.press("5", "J")
        self.expect_selected(BIKE_REPAIR)
        self.press("J")

        self.page.wait_for_timeout(200)
        self.expect_selected(BIKE_REPAIR)

    def test_shift_k_on_the_first_thread_does_nothing_and_previous_thread_isnt_offered(self):
        self.open_thread(ROWS[0])

        self.press("K")

        self.page.wait_for_timeout(200)
        self.expect_selected(ROWS[0])
        self.press("Control+k")
        expect(self.page.get_by_role("option", name="Next thread")).to_have_count(1)
        expect(self.page.get_by_role("option", name="Previous thread")).to_have_count(0)

    def test_j_typed_with_shift_held_after_a_count_opens_the_thread_that_many_rows_down(self):
        self.open_thread(TRAIL_MAP)

        self.press("2")
        self.press_with_shift("J")

        self.expect_selected(LEASE_RENEWAL)

    def test_shift_j_and_shift_k_move_the_cursor_to_the_thread_they_open(self):
        self.open_thread(TRAIL_MAP)

        self.press("J")
        self.expect_selected(WORKSHOP_RECAP)
        expect(support.row_with_subject(self.page, WORKSHOP_RECAP).locator(".mm-row")).to_be_focused()
        self.press("K")
        self.expect_selected(TRAIL_MAP)
        expect(support.row_with_subject(self.page, TRAIL_MAP).locator(".mm-row")).to_be_focused()

    def test_a_click_on_new_message_drops_a_count(self):
        self.open_offsite_agenda()
        self.press("5")

        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.composer().locator(".mm-discard").click()
        expect(self.composer()).to_be_hidden()
        before = self.reader_scroll()
        self.press("j")

        self.assertEqual(self.reader_scroll(), before + 40)

    def test_a_click_in_an_email_drops_a_count(self):
        self.open_offsite_agenda()
        self.press("5")

        self.page.frame_locator(support.FRAMES).first.locator("body").click()
        before = self.reader_scroll()
        self.press("j")

        self.assertEqual(self.reader_scroll(), before + 40)

    def test_a_click_on_a_row_drops_a_count(self):
        self.open_thread(TRAIL_MAP)
        self.press("5")

        support.row_with_subject(self.page, OFFSITE_AGENDA_ROW).locator(".mm-row").click()
        expect(self.page.locator(".mm-email")).to_have_count(3)
        before = self.reader_scroll()
        self.press("j")

        self.assertEqual(self.reader_scroll(), before + 40)

    def test_r_opens_a_reply(self):
        self.open_thread(TRAIL_MAP)

        self.press("r")

        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        expect(self.composer().locator("[name=subject]")).to_have_value(f"Re: {TRAIL_MAP}")

    def test_a_opens_a_reply_to_all(self):
        self.open_thread(TRAIL_MAP)

        self.press("a")

        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "Reply all")
        expect(self.composer().locator("[name=subject]")).to_have_value(f"Re: {TRAIL_MAP}")

    def test_f_opens_a_forward(self):
        self.open_thread(TRAIL_MAP)

        self.press("f")

        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "Forward")
        expect(self.composer().locator("[name=subject]")).to_have_value(f"Fwd: {TRAIL_MAP}")

    def test_shift_u_marks_the_thread_unread_and_goes_back_to_the_list(self):
        self.open_thread(TRAIL_MAP)
        item = support.row_with_subject(self.page, TRAIL_MAP)
        expect(item).not_to_have_class(UNREAD)

        self.press("U")

        self.expect_list()
        expect(item).to_have_class(UNREAD)
        expect(item.locator(".mm-row")).to_be_focused()

    def test_u_goes_back_to_the_list_with_the_threads_row_focused(self):
        self.open_thread(TRAIL_MAP)
        self.page.frame_locator(support.FRAMES).first.locator("body").click()

        self.press("u")

        self.expect_list()
        expect(support.row_with_subject(self.page, TRAIL_MAP).locator(".mm-row")).to_be_focused()

    def test_the_thread_commands_are_listed_while_a_thread_with_neighbours_is_open(self):
        self.open_inbox()
        self.press("Control+k")
        expect(self.page.get_by_role("option")).to_have_text(["New message"])
        self.press("Escape")

        support.open_thread(self.page, TRAIL_MAP)
        self.press("Control+k")
        expect(self.page.get_by_role("option", name="Next thread")).to_have_count(1)
        expect(self.page.get_by_role("option", name="Previous thread")).to_have_count(1)
        self.press("Escape")

        support.open_thread(self.page, BIKE_REPAIR)
        self.press("Control+k")
        expect(self.page.get_by_role("option", name="Next thread")).to_have_count(0)
        expect(self.page.get_by_role("option", name="Previous thread")).to_have_count(1)

    def test_next_thread_and_previous_thread_from_the_command_bar_open_the_neighbouring_threads(self):
        self.open_thread(TRAIL_MAP)

        self.press("Control+k")
        self.page.keyboard.type("Next thread")
        self.press("Enter")
        self.expect_selected(WORKSHOP_RECAP)

        self.press("Control+k")
        self.page.keyboard.type("Previous thread")
        self.press("Enter")
        self.expect_selected(TRAIL_MAP)


class NarrowThreadKeysTests(VimTestCase):
    context_options = {"viewport": {"width": 360, "height": 760}}

    def test_u_goes_back_to_the_list_with_the_threads_row_focused(self):
        self.open_thread(TRAIL_MAP)
        expect(self.page.locator(".mm-list-pane")).to_be_hidden()

        self.press("u")

        self.expect_list()
        expect(self.page.locator(".mm-list-pane")).to_be_visible()
        expect(support.row_with_subject(self.page, TRAIL_MAP).locator(".mm-row")).to_be_focused()

    def test_shift_j_opens_the_next_thread_while_the_list_is_hidden(self):
        self.open_thread(TRAIL_MAP)

        self.press("J")

        self.expect_selected(WORKSHOP_RECAP)


class VimrcTests(VimTestCase):
    def test_a_nnoremap_map_moves_the_cursor(self):
        self.open_inbox({"vimrc": ["nnoremap n j", "nnoremap e k"]})

        self.press("n", "3", "n", "e")

        self.expect_cursor_on(2)

    def test_a_map_to_a_command_runs_it(self):
        self.open_thread(TRAIL_MAP, {"vimrc": ["nnoremap Q :go-to-inbox<CR>"]})

        self.press("Q")

        self.expect_list()

    def test_a_leader_map_runs_after_the_leader(self):
        vimrc = ['let mapleader = " "', "nnoremap <leader>d 3j", "nnoremap <Leader>i :go-to-inbox<CR>"]
        self.open_inbox({"vimrc": vimrc})

        self.press("j", "Space", "d")
        self.expect_cursor_on(3)

        support.open_thread(self.page, TRAIL_MAP)
        self.press("Space", "i")
        self.expect_list()

    def test_a_leader_map_that_a_longer_one_starts_runs_at_once_when_another_key_follows(self):
        self.open_inbox({"vimrc": ["nnoremap <leader>g 3j", "nnoremap <leader>gg :new-message<CR>"]})
        self.press("j")

        self.press("\\", "g", "j")

        self.expect_cursor_on(4)
        expect(self.composer()).to_have_count(0)
        self.press("\\", "g", "g")
        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", "New message")

    def test_a_map_that_a_longer_map_starts_runs_after_timeoutlen(self):
        self.open_inbox({"vimrc": "set timeoutlen=300\nnnoremap ,a j\nnnoremap ,ab k"})
        self.press("j")

        self.press(",", "a")
        self.page.wait_for_timeout(100)
        self.expect_cursor_on(0)

        self.expect_cursor_on(1)
        self.press(",", "a", "b")
        self.expect_cursor_on(0)

    def test_keys_held_for_a_map_are_dropped_by_a_click_on_new_message(self):
        self.open_thread(TRAIL_MAP, {"vimrc": HELD_REPLY_VIMRC})
        self.press(",", "r")

        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_have_attribute("aria-label", "New message")
        self.page.wait_for_timeout(600)
        expect(self.composer()).to_have_attribute("aria-label", "New message")
        expect(self.composer().locator("[name=subject]")).to_have_value("")

    def test_keys_held_for_a_map_are_dropped_by_a_click_in_an_email(self):
        self.open_thread(TRAIL_MAP, {"vimrc": HELD_REPLY_VIMRC})
        self.press(",", "r")

        self.page.frame_locator(support.FRAMES).first.locator("body").click()

        self.page.wait_for_timeout(600)
        expect(self.composer()).to_have_count(0)

    def test_keys_held_for_a_map_are_dropped_when_a_dialog_opens_without_a_key_or_click(self):
        self.open_thread(TRAIL_MAP, {"vimrc": HELD_REPLY_VIMRC})
        self.press(",", "r")

        self.page.evaluate(
            """() => document.body.append(
                Object.assign(document.createElement("dialog"), { open: true, textContent: "Another plugin's dialog" }))"""
        )

        self.page.wait_for_timeout(600)
        expect(self.composer()).to_have_count(0)

    def test_control_k_after_keys_held_for_a_map_runs_the_map_and_opens_nothing_more(self):
        self.open_thread(TRAIL_MAP, {"vimrc": HELD_REPLY_VIMRC})

        self.press(",", "r", "Control+k")

        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        self.page.wait_for_timeout(200)
        expect(self.page.locator("dialog[open]")).to_have_count(1)
        expect(self.bar()).to_have_count(0)

    def test_a_key_that_runs_keys_held_for_a_map_isnt_typed_into_the_composer_the_map_opens(self):
        self.open_thread(TRAIL_MAP, {"vimrc": HELD_REPLY_VIMRC})

        self.press(",", "r", "x")

        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        body = self.composer().locator("[name=body]")
        expect(body).to_be_focused()
        self.page.wait_for_timeout(200)
        expect(body).not_to_have_value(re.compile("^x"))

    def test_a_key_that_runs_keys_held_for_a_map_isnt_typed_into_a_field_the_map_focuses(self):
        vimrc = "set timeoutlen=300\nnnoremap ,f :test.focus-field<CR>\nnnoremap ,fa j"
        self.open_inbox({"vimrc": vimrc}, {"focus-field.js": FIELD_PLUGIN})
        self.press("j")

        self.press(",", "f", "x")

        field = self.page.locator(".field-of-another-plugin")
        expect(field).to_be_focused()
        self.page.wait_for_timeout(200)
        expect(field).to_have_value("")

    def test_a_shift_space_map_runs_on_shift_and_space_and_not_on_space(self):
        self.open_inbox({"vimrc": ["nnoremap <S-Space> 3j", "nnoremap <Space> k"]})
        self.press("j")

        self.press("Shift+Space")
        self.expect_cursor_on(3)
        self.press("Space")
        self.expect_cursor_on(2)

    def test_a_bad_vimrc_line_stops_the_plugin_with_a_notice_naming_it(self):
        self.serve_vim({"vimrc": ["nnoremap n j", "imap jk <Esc>"]})
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text(
            "The plugin plugins/vim/vim.js didn't start: vimrc line 2: imap isn't supported"
        )
        self.press("j")
        self.page.wait_for_timeout(200)
        expect(self.rows().first).not_to_be_focused()

    def test_a_vimrc_option_of_the_wrong_type_stops_the_plugin_with_a_notice(self):
        self.serve_vim({"vimrc": {"nnoremap": "n j"}})
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text(
            "The plugin plugins/vim/vim.js didn't start: the vimrc option must be a string or a list of strings"
        )
