"""What the end-to-end tests share: the browser, the page's address and screenshots of failures."""

import os
import sys
import unittest

from playwright.sync_api import expect, sync_playwright

REPOSITORY = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))

import stalwart  # noqa: E402

APP_URL = stalwart.PUBLIC_URL + "/"
USER = stalwart.USER
OUTPUT = "/output"
TIMEOUT = 10_000

expect.set_options(timeout=TIMEOUT)

_playwright = None
_browser = None


def browser():
    """The one Chromium the tests share, started on first use."""
    global _playwright, _browser
    if _browser is None:
        _playwright = sync_playwright().start()
        _browser = _playwright.chromium.launch()
    return _browser


def stop_browser():
    if _browser is not None:
        _browser.close()
    if _playwright is not None:
        _playwright.stop()


def new_context(**options):
    context = browser().new_context(**options)
    context.set_default_timeout(TIMEOUT)
    return context


def open_app(page):
    """Opens the page and waits until it shows the connected account's name."""
    page.goto(APP_URL)
    expect(page.locator(".mm-account")).to_have_text(USER)


def loaded_stylesheets(page):
    """The addresses, in document order, of the stylesheets the page has actually loaded."""
    return page.locator("link[rel=stylesheet]").evaluate_all(
        "links => links.filter(link => performance.getEntriesByName(link.href)[0]?.responseStatus === 200)"
        ".map(link => link.href)"
    )


class PageTestCase(unittest.TestCase):
    """Each test gets a new browser context, made with context_options, and a new page, self.page.

    The test opens the app itself. Uncaught errors in the page are collected in
    self.page_errors.
    """

    context_options = {}

    def setUp(self):
        context = new_context(**self.context_options)
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.addCleanup(self.page.close)
        self.page_errors = []
        self.page.on("pageerror", lambda error: self.page_errors.append(str(error)))


class ScreenshotOnFailure(unittest.TextTestResult):
    """Saves a screenshot of a failing test's page to OUTPUT, named after the test.

    unittest reports a failure as it happens, before tearDown, so the page is still open.
    """

    def addFailure(self, test, err):
        save_screenshot(test)
        super().addFailure(test, err)

    def addError(self, test, err):
        save_screenshot(test)
        super().addError(test, err)


def save_screenshot(test):
    page = getattr(test, "page", None)
    if page is None or page.is_closed():
        return
    path = os.path.join(OUTPUT, f"{test.id()}.png")
    try:
        page.screenshot(path=path, full_page=True)
    # A page too broken to photograph mustn't hide the test's own failure.
    except Exception as error:
        print(f"Couldn't save a screenshot to {path}: {error}", file=sys.stderr)
