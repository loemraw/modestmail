"""What the end-to-end tests share: the browser, the page's address, the seeded mail, the reader's
frames and screenshots of failures."""

import collections
import email
import email.policy
import json
import os
import re
import sys
import unittest

from playwright.sync_api import expect, sync_playwright

REPOSITORY = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))

import stalwart  # noqa: E402

APP_URL = stalwart.PUBLIC_URL + "/"
USER = stalwart.USER
JMAP_API = "**/jmap/"
FRAMES = ".mm-reader iframe.mm-email-body"
OUTPUT = "/output"
TIMEOUT = 10_000

expect.set_options(timeout=TIMEOUT)

_playwright = None
_browsers = {}


def browser(**launch_options):
    """The Chromium the tests share for these launch options, started on first use."""
    global _playwright
    key = json.dumps(launch_options, sort_keys=True)
    if key not in _browsers:
        if _playwright is None:
            _playwright = sync_playwright().start()
        _browsers[key] = _playwright.chromium.launch(**launch_options)
    return _browsers[key]


def stop_browsers():
    for started in _browsers.values():
        started.close()
    if _playwright is not None:
        _playwright.stop()


def new_context(launch_options=None, **options):
    context = browser(**(launch_options or {})).new_context(**options)
    context.set_default_timeout(TIMEOUT)
    return context


def open_app(page):
    """Opens the page and waits until it shows the connected account's name."""
    page.goto(APP_URL)
    expect(page.locator(".mm-account")).to_have_text(USER)


def open_inbox(page):
    """Opens the page and waits until the Inbox shows its threads, or says it has none."""
    open_app(page)
    page.locator(".mm-item, .mm-list-empty").first.wait_for(state="attached")


InboxRow = collections.namedtuple("InboxRow", "subject unread count")


def inbox_rows():
    """The rows the seeded Inbox should list, newest first, as InboxRow.

    A thread is the seed emails with the same subject once leading "Re: " is removed, and it is
    listed if one of them is in the Inbox. Its row is its newest Inbox email, with the count of
    all the thread's emails.
    """
    with open(os.path.join(stalwart.SEED_FOLDER, "index.json")) as file:
        entries = json.load(file)
    threads = collections.defaultdict(list)
    for entry in entries:
        threads[thread_name(entry["file"])].append(entry)
    rows = []
    for emails in threads.values():
        in_inbox = [entry for entry in emails if entry["mailbox"] == "inbox"]
        if not in_inbox:
            continue
        newest = max(in_inbox, key=lambda entry: stalwart.parse_iso_datetime(entry["receivedAt"]))
        rows.append((stalwart.parse_iso_datetime(newest["receivedAt"]), InboxRow(
            subject=seed_subject(newest["file"]),
            unread="$seen" not in newest["keywords"],
            count=len(emails),
        )))
    rows.sort(key=lambda row: row[0], reverse=True)
    return [row for _, row in rows]


def seed_subject(file_name):
    with open(os.path.join(stalwart.SEED_FOLDER, file_name)) as file:
        for line in file:
            if line.lower().startswith("subject:"):
                return line.split(":", 1)[1].strip()
    raise ValueError(f"{file_name} has no Subject header")


def thread_name(file_name):
    return re.sub(r"^(re:\s*)+", "", seed_subject(file_name), flags=re.IGNORECASE).lower()


def seed_message(file_name):
    """A seed email, parsed."""
    with open(os.path.join(stalwart.SEED_FOLDER, file_name), "rb") as file:
        return email.message_from_binary_file(file, policy=email.policy.default)


def row_with_subject(page, subject):
    """The list's .mm-item whose subject is exactly subject."""
    exact = re.compile(f"^{re.escape(subject)}$")
    return page.locator(".mm-item").filter(has=page.locator(".mm-row-subject", has_text=exact))


def open_thread(page, subject):
    """Clicks the row whose subject is subject, and waits until the reader shows each of the
    thread's emails in its frame."""
    item = row_with_subject(page, subject)
    item.locator(".mm-row").click()
    # The row is selected as the reader starts on the thread, so what follows is this thread's.
    expect(item).to_have_class(re.compile(r"\bis-selected\b"))
    expect(page.locator(".mm-thread")).to_be_attached()
    wait_for_email_frames(page)


def wait_for_email_frames(page):
    """Waits until every email frame in the reader has loaded and shows its email."""
    page.wait_for_function(
        """(selector) => [...document.querySelectorAll(selector)].every((frame) => {
            const doc = frame.contentDocument;
            return doc?.readyState === "complete" && doc.body?.childElementCount > 0;
        })""",
        arg=FRAMES,
    )


def in_email_frame(page, script, arg=None, index=0):
    """Runs script, a JavaScript function of an email frame's document and arg, from the page.

    The frame runs no scripts of its own, but the page can reach into it: the frame is
    sandboxed with allow-same-origin.
    """
    return page.evaluate(
        f"([selector, index, arg]) => ({script})(document.querySelectorAll(selector)[index].contentDocument, arg)",
        [FRAMES, index, arg],
    )


def change_jmap_requests(page, change):
    """Calls change(name, arguments) on every method call the page posts to the JMAP API.

    change edits the arguments in place; the edited request is the one the server gets.
    """

    def edit(route):
        if route.request.method != "POST":
            route.fallback()
            return
        body = json.loads(route.request.post_data)
        for name, arguments, _ in body["methodCalls"]:
            change(name, arguments)
        route.fallback(post_data=json.dumps(body))

    page.route(JMAP_API, edit)


def page_colour(page, variable):
    """The colour a CSS variable resolves to on the page, as getComputedStyle writes colours."""
    return page.evaluate(
        """(variable) => {
            const probe = document.createElement("span");
            probe.style.color = `var(${variable})`;
            document.body.append(probe);
            const colour = getComputedStyle(probe).color;
            probe.remove();
            return colour;
        }""",
        variable,
    )


def loaded_stylesheets(page):
    """The addresses, in document order, of the stylesheets the page has actually loaded."""
    return page.locator("link[rel=stylesheet]").evaluate_all(
        "links => links.filter(link => performance.getEntriesByName(link.href)[0]?.responseStatus === 200)"
        ".map(link => link.href)"
    )


class PageTestCase(unittest.TestCase):
    """Each test gets a new browser context, made with context_options in a browser launched with
    launch_options, and a new page, self.page.

    The test opens the app itself. Uncaught errors in the page are collected in
    self.page_errors.
    """

    launch_options = {}
    context_options = {}

    def setUp(self):
        context = new_context(self.launch_options, **self.context_options)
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
