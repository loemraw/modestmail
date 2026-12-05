"""The screens the page shows when the JMAP session can't be fetched."""

from playwright.sync_api import expect

import support

REFUSED = "The mail server refused the request"


class ConnectionProblemTests(support.PageTestCase):
    def answer_session_with(self, handler):
        self.page.route("**/.well-known/jmap", handler)
        self.page.goto(support.APP_URL)

    def test_a_refused_session_shows_the_refused_screen(self):
        self.answer_session_with(lambda route: route.fulfill(status=401))

        expect(self.page.locator(".mm-screen h1")).to_have_text(REFUSED)

    def test_a_session_without_credentials_shows_the_refused_screen(self):
        self.answer_session_with(
            lambda route: route.fulfill(
                status=200, content_type="application/json", body='{"username": "", "primaryAccounts": {}}'
            )
        )

        expect(self.page.locator(".mm-screen h1")).to_have_text(REFUSED)

    def test_an_unreachable_server_shows_the_connection_screen(self):
        self.answer_session_with(lambda route: route.abort())

        expect(self.page.locator(".mm-screen h1")).to_have_text("Couldn't connect to the mail server")
        expect(self.page.locator(".mm-screen p")).to_contain_text("reloading the page")

    def test_an_answer_that_isnt_a_session_shows_the_connection_screen(self):
        self.answer_session_with(
            lambda route: route.fulfill(status=200, content_type="text/html", body="<!DOCTYPE html><title>Sign in</title>")
        )

        expect(self.page.locator(".mm-screen h1")).to_have_text("Couldn't connect to the mail server")
        expect(self.page.locator(".mm-screen p")).to_contain_text("didn't answer with a JMAP session")

    def test_try_again_reloads_the_page_and_connects(self):
        requests = []

        def refuse_the_first_request(route):
            requests.append(route.request.url)
            if len(requests) == 1:
                route.fulfill(status=401)
            else:
                route.fallback()

        self.answer_session_with(refuse_the_first_request)
        expect(self.page.locator(".mm-screen h1")).to_have_text(REFUSED)
        with self.page.expect_navigation():
            self.page.get_by_role("button", name="Try again").click()

        expect(self.page.locator(".mm-account")).to_have_text(support.USER)
