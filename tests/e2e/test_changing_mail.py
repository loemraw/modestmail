from playwright.sync_api import expect

import support
from support import (
    RECEIPT_TO_READ,
    REPLIED_TO_ARCHIVE,
    REPLIED_TO_MARK_UNREAD,
    TO_ARCHIVE,
    TO_MARK_READ,
    TO_MARK_UNREAD,
    TO_TRASH,
    UNREAD,
)


class ChangingMailTests(support.AppTestCase):
    def test_opening_an_unread_thread_marks_it_read(self):
        row = support.row(self.page, TO_MARK_READ)
        expect(row).to_have_class(UNREAD)
        row.click()
        expect(row).not_to_have_class(UNREAD)

    def test_e_archives_the_selected_thread_out_of_the_inbox_into_archive(self):
        page = self.page
        row = support.row(page, TO_ARCHIVE)
        support.open_thread(page, TO_ARCHIVE)
        page.keyboard.press("Escape")
        expect(page.locator(".mm-reader-empty")).to_be_visible()
        expect(row).to_have_attribute("aria-selected", "true")

        page.keyboard.press("e")
        expect(row).to_have_count(0)
        support.show_folder(page, "Archive")
        expect(support.row_with_subject(page, TO_ARCHIVE.subject)).to_have_count(1)

    def test_move_to_trash_from_the_command_bar_moves_the_thread_to_the_trash_mailbox(self):
        page = self.page
        row = support.row(page, TO_TRASH)
        support.open_thread(page, TO_TRASH)
        support.run_command(page, "Move to Trash")
        expect(row).to_have_count(0)
        expect(page.locator(".mm-reader-empty")).to_be_visible()
        self.assertIn(TO_TRASH.subject, support.subjects_in_mailbox("trash"))
        self.assertNotIn(TO_TRASH.subject, support.subjects_in_mailbox("inbox"))

    def test_shift_u_marks_the_open_thread_unread(self):
        page = self.page
        row = support.row(page, TO_MARK_UNREAD)
        support.open_thread(page, TO_MARK_UNREAD)
        expect(row).not_to_have_class(UNREAD)
        page.keyboard.press("Shift+U")
        expect(page.locator(".mm-reader-empty")).to_be_visible()
        expect(row).to_have_class(UNREAD)

    def test_the_folders_unread_count_drops_after_opening_an_unread_thread_in_that_folder(self):
        page = self.page
        support.show_folder(page, "Receipts")
        count = support.folder_button(page, "Receipts").locator(".folders-unread")
        expect(count).to_have_count(1)
        before = int(count.text_content().split()[0])
        row = support.row(page, RECEIPT_TO_READ, "Receipts")
        expect(row).to_have_class(UNREAD)

        row.click()
        expect(row).not_to_have_class(UNREAD)
        if before == 1:
            expect(count).to_have_count(0)
        else:
            expect(count).to_have_text(f"{before - 1} unread")

    def test_mark_unread_on_a_thread_ending_in_alices_sent_reply_marks_its_inbox_email_unread(self):
        page = self.page
        [received] = REPLIED_TO_MARK_UNREAD.in_mailbox("inbox")
        [reply] = REPLIED_TO_MARK_UNREAD.in_mailbox("sent")
        row = support.row(page, REPLIED_TO_MARK_UNREAD)
        expect(row).not_to_have_class(UNREAD)
        support.open_thread(page, REPLIED_TO_MARK_UNREAD)
        page.keyboard.press("Shift+U")
        expect(row).to_have_class(UNREAD)
        self.assertNotIn("$seen", support.server_copy(received)["keywords"])
        self.assertIn("$seen", support.server_copy(reply)["keywords"])

    def test_archiving_a_thread_ending_in_alices_sent_reply_moves_only_its_inbox_email_to_archive(self):
        page = self.page
        [received] = REPLIED_TO_ARCHIVE.in_mailbox("inbox")
        [reply] = REPLIED_TO_ARCHIVE.in_mailbox("sent")
        row = support.row(page, REPLIED_TO_ARCHIVE)
        support.open_thread(page, REPLIED_TO_ARCHIVE)
        page.keyboard.press("e")
        expect(row).to_have_count(0)
        self.assertEqual(support.server_copy(received)["mailboxes"], {"archive"})
        self.assertEqual(support.server_copy(reply)["mailboxes"], {"sent"})
