from playwright.sync_api import expect

import support
from support import ARROW_DOWN_OPENS, ARROW_DOWN_SKIPS, BOOK_CLUB, PINEAPPLE, TRAIL_MAP, UNREAD

LEFT_OUT_OF_FOLDERS = ["inbox", "trash", "junk"]
BULK = "Bulk"
BULK_EMAILS = 60


class CommandBarTests(support.AppTestCase):
    def test_typing_finds_go_to_receipts_and_enter_shows_its_three_threads(self):
        page = self.page
        page.keyboard.press("Control+k")
        expect(page.locator(".mm-palette")).to_be_visible()
        page.keyboard.type("Receipts")
        expect(page.locator(".mm-palette-item.is-active")).to_have_text("Go to Receipts")
        page.keyboard.press("Enter")
        expect(page.locator(".mm-title")).to_have_text("Receipts")
        receipts = support.seeded_threads_in("Receipts")
        self.assertEqual(len(receipts), 3)
        expect(page.locator(".mm-item")).to_have_count(3)
        self.assertEqual(set(support.listed_subjects(page)), {thread.row_subject("Receipts") for thread in receipts})


class SearchTests(support.AppTestCase):
    def test_searching_for_pineapple_shows_a_search_view_with_only_the_pineapple_email(self):
        page = self.page
        page.keyboard.press("/")
        expect(page.locator(".mm-palette-input")).to_be_focused()
        page.keyboard.type("pineapple")
        page.keyboard.press("Enter")
        expect(page.locator(".mm-title")).to_have_text("Search: pineapple")
        expect(page.locator(".mm-item")).to_have_count(1)
        expect(page.locator(".mm-row-subject")).to_have_text(PINEAPPLE.subject)


class FoldersPanelTests(support.AppTestCase):
    def test_it_lists_inbox_and_every_mailbox_but_inbox_trash_and_junk(self):
        names = self.page.locator('.mm-panel[data-panel="folders"] button > span:first-child').all_text_contents()
        shown = [mailbox["name"] for mailbox in support.mailboxes() if mailbox["role"] not in LEFT_OUT_OF_FOLDERS]
        expected = ["Inbox"] + shown
        self.assertEqual(sorted(names), sorted(expected))

    def test_its_buttons_switch_views(self):
        page = self.page
        support.show_folder(page, "Archive")
        expect(support.folder_button(page, "Archive")).to_have_attribute("aria-current", "page")
        for thread in support.seeded_threads_in("archive"):
            expect(support.row(page, thread, "archive")).to_have_count(1)
        support.show_folder(page, "Inbox")
        expect(support.folder_button(page, "Inbox")).to_have_attribute("aria-current", "page")

    def test_enter_on_a_focused_folder_button_switches_folder(self):
        page = self.page
        support.folder_button(page, "Receipts").focus()
        page.keyboard.press("Enter")
        expect(page.locator(".mm-title")).to_have_text("Receipts")


class KeyboardTests(support.AppTestCase):
    def test_j_and_k_move_the_selection(self):
        page = self.page
        rows = page.locator(".mm-item")
        expect(rows.nth(0)).to_have_attribute("aria-selected", "true")
        page.keyboard.press("j")
        expect(rows.nth(1)).to_have_attribute("aria-selected", "true")
        expect(rows.nth(0)).to_have_attribute("aria-selected", "false")
        page.keyboard.press("k")
        expect(rows.nth(0)).to_have_attribute("aria-selected", "true")
        expect(rows.nth(1)).to_have_attribute("aria-selected", "false")

    def test_shortcuts_work_while_focus_is_inside_an_email(self):
        page = self.page
        subjects = support.listed_subjects(page)
        next_subject = subjects[subjects.index(TRAIL_MAP.row_subject()) + 1]
        support.open_thread(page, TRAIL_MAP)
        # The corner is the frame's padding, away from the email's links.
        page.locator(support.FRAMES).click(position={"x": 4, "y": 4})
        self.assertEqual(page.evaluate("document.activeElement.tagName"), "IFRAME")
        page.keyboard.press("j")
        expect(support.row_with_subject(page, next_subject)).to_have_attribute("aria-selected", "true")
        expect(page.locator(".mm-thread-subject")).to_have_text(next_subject)


class ArrowDownInsideAnEmailTests(support.AppTestCase):
    # Short enough that the opened email doesn't fit in the reader, so ArrowDown has somewhere to scroll.
    context_options = {"viewport": {"width": 1280, "height": 300}}

    def test_arrow_down_inside_an_email_scrolls_it_keeps_its_thread_open_and_leaves_the_next_thread_unread(self):
        page = self.page
        subjects = support.listed_subjects(page)
        opened = subjects.index(ARROW_DOWN_OPENS.row_subject())
        self.assertEqual(subjects.index(ARROW_DOWN_SKIPS.row_subject()), opened + 1)
        next_row = support.row(page, ARROW_DOWN_SKIPS)
        expect(next_row).to_have_class(UNREAD)

        support.open_thread(page, ARROW_DOWN_OPENS)
        page.locator(support.FRAMES).click(position={"x": 4, "y": 4})
        self.assertEqual(page.evaluate("document.activeElement.tagName"), "IFRAME")
        reader = page.locator(".mm-reader")
        scrolled = reader.evaluate("(reader) => reader.scrollTop")
        self.assertLess(scrolled, reader.evaluate("(reader) => reader.scrollHeight - reader.clientHeight"))
        page.keyboard.press("ArrowDown")
        page.wait_for_function(
            "([selector, scrolled]) => document.querySelector(selector).scrollTop > scrolled",
            arg=[".mm-reader", scrolled],
        )
        expect(support.row(page, ARROW_DOWN_OPENS)).to_have_attribute("aria-selected", "true")
        expect(page.locator(".mm-thread-subject")).to_have_text(ARROW_DOWN_OPENS.subject)
        expect(next_row).to_have_class(UNREAD)


class ShowMoreTests(support.AppTestCase):
    @classmethod
    def setUpClass(cls):
        support.create_mailbox_with_emails(BULK, BULK_EMAILS)
        super().setUpClass()

    def test_show_more_keeps_the_lists_scroll_position(self):
        page = self.page
        support.show_folder(page, BULK)
        more = page.locator(".mm-more")
        expect(more).to_be_visible()
        pane = page.locator(".mm-list-pane")
        bottom = pane.evaluate("(pane) => { pane.scrollTop = pane.scrollHeight; return pane.scrollTop; }")
        self.assertGreater(bottom, 0)

        more.click()
        expect(page.locator(".mm-item")).to_have_count(BULK_EMAILS)
        self.assertGreaterEqual(pane.evaluate("(pane) => pane.scrollTop"), bottom - 1)


class NarrowScreenTests(support.AppTestCase):
    context_options = {"viewport": {"width": 375, "height": 700}}

    def test_the_list_shows_then_a_thread_shows_with_a_back_button_and_back_returns_to_the_list(self):
        page = self.page
        list_pane = page.locator(".mm-list-pane")
        reader = page.locator(".mm-reader")
        back = page.locator(".mm-back-button")
        expect(list_pane).to_be_visible()
        expect(reader).to_be_hidden()

        support.row(page, BOOK_CLUB).click()
        expect(reader).to_be_visible()
        expect(page.locator(".mm-thread-subject")).to_have_text(BOOK_CLUB.subject)
        expect(back).to_be_visible()
        expect(list_pane).to_be_hidden()

        back.click()
        expect(list_pane).to_be_visible()
        expect(reader).to_be_hidden()
        expect(back).to_be_hidden()
