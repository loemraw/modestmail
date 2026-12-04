"""What the end-to-end tests share: the browser, signing in, the seeded mail, and the server."""

import email
import email.policy
import email.utils
import json
import os
import re
import sys
import unittest
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright

REPOSITORY = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))

import stalwart  # noqa: E402

APP_URL = stalwart.PUBLIC_URL + "/"
OUTPUT = "/output"
TIMEOUT = 10_000
UNREAD = re.compile(r"\bis-unread\b")
FRAMES = ".mm-reader iframe.mm-email-body"

expect.set_options(timeout=TIMEOUT)


class SeedEmail:
    def __init__(self, entry):
        self.file = entry["file"]
        self.mailbox = entry["mailbox"]
        self.keywords = entry["keywords"]
        self.received_at = datetime.fromisoformat(entry["receivedAt"])
        with open(os.path.join(stalwart.SEED_FOLDER, self.file), "rb") as file:
            self.message = email.message_from_binary_file(file, policy=email.policy.default)
        self.subject = str(self.message["Subject"])
        self.sender = self.message["From"].addresses[0]


class SeedThread:
    def __init__(self, emails):
        self.emails = sorted(emails, key=lambda seed_email: seed_email.received_at)
        self.subject = self.emails[-1].subject

    def in_mailbox(self, mailbox):
        return [seed_email for seed_email in self.emails if seed_email.mailbox == mailbox]

    def row_subject(self, mailbox="inbox"):
        """The subject on the thread's row in a mailbox's list: that of its newest email there."""
        return self.in_mailbox(mailbox)[-1].subject


def load_seed():
    with open(os.path.join(stalwart.SEED_FOLDER, "index.json")) as file:
        emails = [SeedEmail(entry) for entry in json.load(file)]
    by_topic = {}
    for seed_email in emails:
        topic = re.sub(r"^(re:\s*)+", "", seed_email.subject, flags=re.IGNORECASE)
        by_topic.setdefault(topic, []).append(seed_email)
    return [SeedThread(group) for group in by_topic.values()]


THREADS = load_seed()


def seeded_thread(file):
    return next(thread for thread in THREADS if any(seed_email.file == file for seed_email in thread.emails))


def seeded_threads_in(mailbox):
    return [thread for thread in THREADS if thread.in_mailbox(mailbox)]


def html_body(seed_email):
    return seed_email.message.get_body(preferencelist=("html",)).get_content()


def text_body(seed_email):
    return seed_email.message.get_body(preferencelist=("plain",)).get_content()


def seeded_attachment(thread, name):
    for seed_email in thread.emails:
        for part in seed_email.message.iter_attachments():
            if part.get_filename() == name:
                return part.get_content()
    raise LookupError(f"No attachment {name} in {thread.subject}")


def seeded_content_ids(thread):
    parts = [part for seed_email in thread.emails for part in seed_email.message.walk()]
    return [str(part["Content-ID"]).strip("<>") for part in parts if part["Content-ID"]]


NEWSLETTER = seeded_thread("03-newsletter.eml")
OFFSITE_AGENDA = seeded_thread("04-offsite-agenda.eml")
TRAIL_MAP = seeded_thread("07-trail-map.eml")
WORKSHOP_RECAP = seeded_thread("08-workshop-recap.eml")
PINEAPPLE = seeded_thread("10-pineapple-cake.eml")
BOOK_CLUB = seeded_thread("12-book-club.eml")
ROOM_BOOKING = seeded_thread("29-room-booking.eml")
HOSTILE = seeded_thread("30-shared-photos.eml")

# Each test that changes mail has a thread of its own, which no other test relies on.
TO_MARK_READ = seeded_thread("11-garden-plot.eml")
TO_MARK_UNREAD = seeded_thread("13-budget-draft.eml")
TO_ARCHIVE = seeded_thread("14-climbing-gym.eml")
TO_TRASH = seeded_thread("15-park-cleanup.eml")
RECEIPT_TO_READ = seeded_thread("21-receipt-parking.eml")
REPLIED_TO_MARK_UNREAD = seeded_thread("25-ferry-times.eml")
REPLIED_TO_ARCHIVE = seeded_thread("27-concert-tickets.eml")
# The two newest Inbox threads, next to each other in the list: the first is opened, and the
# second must stay unread.
ARROW_DOWN_OPENS = seeded_thread("02-lunch-tomorrow.eml")
ARROW_DOWN_SKIPS = seeded_thread("01-package-pickup.eml")
MOVED_OUT_OF_THE_INBOX = [TO_ARCHIVE, TO_TRASH, REPLIED_TO_ARCHIVE]


def server():
    return stalwart.user_client(os.environ["MODESTMAIL_STALWART"])


def mailboxes():
    client = server()
    return client.call("Mailbox/get", {"accountId": client.account_id, "ids": None})["list"]


def subjects_in_mailbox(role):
    client = server()
    mailbox_id = next(mailbox["id"] for mailbox in mailboxes() if mailbox["role"] == role)
    ids = client.call("Email/query", {"accountId": client.account_id, "filter": {"inMailbox": mailbox_id}})["ids"]
    found = client.call("Email/get", {"accountId": client.account_id, "ids": ids, "properties": ["subject"]})["list"]
    return {found_email["subject"] for found_email in found}


def server_copy(seed_email):
    """The server's copy of a seeded email: its keywords, and its mailboxes as index.json names them."""
    client = server()
    names = {mailbox["id"]: mailbox["role"] or mailbox["name"] for mailbox in mailboxes()}
    message_id = str(seed_email.message["Message-ID"]).strip("<>")
    ids = client.call("Email/query", {"accountId": client.account_id, "limit": 1000})["ids"]
    properties = ["messageId", "mailboxIds", "keywords"]
    found = client.call("Email/get", {"accountId": client.account_id, "ids": ids, "properties": properties})["list"]
    [copy] = [found_email for found_email in found if message_id in (found_email["messageId"] or [])]
    return {"keywords": set(copy["keywords"]), "mailboxes": {names[mailbox_id] for mailbox_id in copy["mailboxIds"]}}


def create_mailbox_with_emails(name, count):
    """Creates a mailbox holding count short emails, each a thread of its own."""
    client = server()
    created = client.call("Mailbox/set", {"accountId": client.account_id, "create": {"mailbox": {"name": name}}})
    mailbox_id = created["created"]["mailbox"]["id"]
    now = datetime.now(timezone.utc)
    emails = {}
    for number in range(1, count + 1):
        sent_at = now - timedelta(hours=number)
        message = (
            "From: Bulk Sender <bulk@example.test>\r\n"
            "To: Alice <alice@example.test>\r\n"
            f"Subject: {name} message {number}\r\n"
            f"Date: {email.utils.format_datetime(sent_at)}\r\n"
            f"Message-ID: <{name.lower()}-{number}@example.test>\r\n"
            "MIME-Version: 1.0\r\n"
            "Content-Type: text/plain; charset=utf-8\r\n"
            "\r\n"
            f"Message {number} of {count}.\r\n"
        )
        emails[str(number)] = {
            "blobId": client.upload(message.encode(), "message/rfc822"),
            "mailboxIds": {mailbox_id: True},
            "keywords": {"$seen": True},
            "receivedAt": stalwart.format_utc(sent_at),
        }
    client.call("Email/import", {"accountId": client.account_id, "emails": emails})


_playwright = None
_browser = None
_signed_in_state = None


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


def signed_in_state():
    """The storage of a browser that has signed in; the first call signs in."""
    global _signed_in_state
    if _signed_in_state is None:
        context = new_context()
        sign_in(context.new_page())
        _signed_in_state = context.storage_state()
        context.close()
    return _signed_in_state


def sign_in(page):
    page.goto(APP_URL)
    submit_sign_in_page(page)
    wait_for_app(page)


def submit_sign_in_page(page):
    """Signs in on the server's own sign-in page, and allows the access it asks for, if it asks."""
    page.locator("#username").fill(stalwart.USER)
    page.locator("#password").fill(stalwart.PASSWORD)
    page.locator("#submit-btn").click()
    allow = page.locator("#allow-btn")
    expect(allow.or_(page.locator(".mm-app")).first).to_be_visible()
    if allow.is_visible():
        allow.click()


def open_app(page):
    page.goto(APP_URL)
    wait_for_app(page)


def wait_for_app(page):
    """Waits for the Inbox's threads and for the plugins, which draw the folders panel once loaded."""
    expect(page.locator(".mm-title")).to_have_text("Inbox")
    expect(page.locator(".mm-item").first).to_be_attached()
    expect(page.locator('.mm-panel[data-panel="folders"]')).to_be_attached()


def row(page, thread, mailbox="inbox"):
    """A seeded thread's row in the list of a mailbox's view."""
    return row_with_subject(page, thread.row_subject(mailbox))


def row_with_subject(page, subject):
    exact = re.compile(f"^{re.escape(subject)}$")
    return page.locator(".mm-item").filter(has=page.locator(".mm-row-subject", has_text=exact))


def listed_subjects(page):
    return page.locator(".mm-row-subject").all_text_contents()


def folder_button(page, name):
    exact = re.compile(f"^{re.escape(name)}$")
    return page.locator('.mm-panel[data-panel="folders"] button').filter(has=page.locator("span", has_text=exact))


def show_folder(page, name):
    folder_button(page, name).click()
    expect(page.locator(".mm-title")).to_have_text(name)


def run_command(page, title):
    """Runs a command from the command bar, found by typing its title."""
    page.keyboard.press("Control+k")
    expect(page.locator(".mm-palette-input")).to_be_focused()
    page.keyboard.type(title)
    expect(page.locator(".mm-palette-item.is-active")).to_contain_text(title)
    page.keyboard.press("Enter")


def open_thread(page, thread, mailbox="inbox"):
    row(page, thread, mailbox).click()
    expect(page.locator(".mm-thread-subject")).to_have_text(thread.subject)
    wait_for_email_frames(page, len(thread.emails))


def wait_for_email_frames(page, count):
    """Waits until the reader has count email frames, each with its own document loaded."""
    page.wait_for_function(
        """([selector, count]) => {
            const frames = [...document.querySelectorAll(selector)];
            return frames.length === count && frames.every((frame) => {
                const doc = frame.contentDocument;
                return doc !== null && doc.readyState === "complete" &&
                    doc.querySelector('meta[http-equiv="Content-Security-Policy"]') !== null;
            });
        }""",
        arg=[FRAMES, count],
    )


def in_email_frame(page, script, arg=None, index=0):
    """Runs script, a JavaScript function of an email frame's document and arg, from the page.

    The frame runs no scripts of its own, but the page may reach into it: the frame is
    sandboxed with allow-same-origin.
    """
    return page.evaluate(
        f"([selector, index, arg]) => ({script})(document.querySelectorAll(selector)[index].contentDocument, arg)",
        [FRAMES, index, arg],
    )


def page_colour(page, variable):
    """The colour a CSS variable resolves to on the page, written as getComputedStyle writes colours."""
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


class AppTestCase(unittest.TestCase):
    """Each class gets a signed-in browser context, made with context_options; each test a new page."""

    context_options = {}

    @classmethod
    def setUpClass(cls):
        cls.context = new_context(storage_state=signed_in_state(), **cls.context_options)
        cls.addClassCleanup(cls.context.close)

    def setUp(self):
        self.page = self.context.new_page()
        self.addCleanup(self.page.close)
        open_app(self.page)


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
