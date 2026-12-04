import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect

import support


class SignInTests(unittest.TestCase):
    def setUp(self):
        context = support.new_context()
        self.addCleanup(context.close)
        self.page = context.new_page()

    def test_signing_in_goes_through_the_servers_sign_in_page_and_lands_on_the_inbox_with_all_its_threads(self):
        page = self.page
        page.goto(support.APP_URL)
        expect(page.locator("#username")).to_be_visible()
        self.assertEqual(urlsplit(page.url).path, "/login")

        support.submit_sign_in_page(page)
        support.wait_for_app(page)
        self.assertEqual(page.url, support.APP_URL)
        listed = set(support.listed_subjects(page))
        inbox = support.seeded_threads_in("inbox")
        staying = [thread for thread in inbox if thread not in support.MOVED_OUT_OF_THE_INBOX]
        self.assertLessEqual({thread.row_subject() for thread in staying}, listed)
        self.assertLessEqual(listed, {thread.row_subject() for thread in inbox})


class SignOutTests(unittest.TestCase):
    def setUp(self):
        context = support.new_context()
        self.addCleanup(context.close)
        self.page = context.new_page()

    def test_signing_out_shows_the_signed_out_screen_and_stays_there(self):
        page = self.page
        # A sign-in of its own: signing out revokes it, and the other tests' sign-in stays valid.
        support.sign_in(page)
        support.run_command(page, "Sign out")
        expect(page.locator(".mm-screen h1")).to_have_text("Signed out")

        navigations = []

        def record_navigation(frame):
            if frame == page.main_frame:
                navigations.append(frame.url)

        page.on("framenavigated", record_navigation)
        page.wait_for_timeout(3000)
        self.assertEqual(navigations, [])
        self.assertEqual(page.url, support.APP_URL)
        expect(page.locator(".mm-screen h1")).to_have_text("Signed out")
