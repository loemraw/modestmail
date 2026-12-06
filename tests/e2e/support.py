"""What the end-to-end tests share: the browser, the page's address, the test account's mail,
the reader's frames and screenshots of failures."""

import collections
import email
import email.policy
import functools
import json
import os
import re
import struct
import sys
import time
import unittest
import urllib.parse
import zlib

from playwright.sync_api import expect, sync_playwright

REPOSITORY = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))

import stalwart  # noqa: E402

APP_URL = stalwart.PUBLIC_URL + "/"
USER = stalwart.USER
JMAP_API = "**/jmap/"
FRAMES = ".mm-reader iframe.mm-email-body"
JMAP_SUBMISSION = "urn:ietf:params:jmap:submission"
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


def method_names(request):
    """The names of the method calls a request to the JMAP API posts; none for any other request."""
    if request.method != "POST" or not request.url.endswith("/jmap/"):
        return []
    return [name for name, _, _ in json.loads(request.post_data)["methodCalls"]]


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


def turn_off_live_updates(page):
    """Keeps the page from hearing of changes on the server: its event stream never connects.

    For tests that count or answer the page's requests in order, which a refresh would upset.
    """

    def refuse_event_stream(route):
        if route.request.resource_type == "eventsource":
            route.abort()
        else:
            route.fallback()

    page.route("**/*", refuse_event_stream)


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


def mail_client():
    """A JMAP client for the test account that talks to the test Stalwart directly."""
    return stalwart.JmapClient(
        os.environ["MODESTMAIL_STALWART"],
        stalwart.USER,
        stalwart.PASSWORD,
        [stalwart.JMAP_CORE, stalwart.JMAP_MAIL, JMAP_SUBMISSION],
    )


def mailbox_ids():
    """The test account's mailbox ids by role, such as "inbox" and "sent", and by name."""
    return stalwart.mailbox_ids_by_role_and_name(mail_client())


def user_identity():
    """The test account's identity for its own address."""
    client = mail_client()
    identities = client.call("Identity/get", {"accountId": client.account_id, "ids": None})["list"]
    return next(identity for identity in identities if identity["email"] == USER)


def update_identity(identity_id, changes):
    client = mail_client()
    client.call("Identity/set", {"accountId": client.account_id, "update": {identity_id: changes}})


def emails_with_subject(subject):
    """The test account's emails whose subject is exactly subject, with their mailboxes, keywords,
    addresses, raw To header and text."""
    client = mail_client()
    ids = client.call("Email/query", {"accountId": client.account_id, "filter": {"subject": subject}})["ids"]
    if not ids:
        return []
    emails = client.call(
        "Email/get",
        {
            "accountId": client.account_id,
            "ids": ids,
            "properties": [
                "subject", "from", "to", "cc", "replyTo", "header:To", "mailboxIds", "keywords", "textBody", "bodyValues",
            ],
            "fetchTextBodyValues": True,
        },
    )["list"]
    return [message for message in emails if message["subject"] == subject]


def wait_until_sent_and_delivered(subject, timeout=15):
    """Waits until an email with subject is in Sent and its delivered copy in the Inbox.

    Returns the two copies, Sent's first, as JMAP Email objects.
    """
    ids = mailbox_ids()
    deadline = time.monotonic() + timeout
    while True:
        emails = emails_with_subject(subject)
        sent = [message for message in emails if ids["sent"] in message["mailboxIds"]]
        delivered = [message for message in emails if ids["inbox"] in message["mailboxIds"]]
        if sent and delivered:
            return sent[0], delivered[0]
        if time.monotonic() > deadline:
            raise AssertionError(
                f"After {timeout} seconds, {subject!r} had {len(sent)} copies in Sent and {len(delivered)} in the Inbox."
            )
        time.sleep(0.25)


def destroy_emails_with_subject(subject):
    """Destroys every email of the test account with subject, so the other tests find only the seed."""
    ids = [message["id"] for message in emails_with_subject(subject)]
    if ids:
        destroy_emails(ids)


def destroy_emails(ids):
    client = mail_client()
    client.call("Email/set", {"accountId": client.account_id, "destroy": ids})


def import_email(raw):
    """Imports raw, an RFC 5322 message as bytes, into the test account's Inbox. Returns its id."""
    client = mail_client()
    blob_id = client.upload(raw, "message/rfc822")
    to_import = {"blobId": blob_id, "mailboxIds": {mailbox_ids()["inbox"]: True}}
    created = client.call("Email/import", {"accountId": client.account_id, "emails": {"email": to_import}})["created"]
    return created["email"]["id"]


def email_parts(email_id):
    """The parts of the test account's email in its htmlBody, then in its attachments, each with its
    partId, blobId, type, name, cid and size."""
    client = mail_client()
    found = client.call(
        "Email/get",
        {
            "accountId": client.account_id,
            "ids": [email_id],
            "properties": ["htmlBody", "attachments"],
            "bodyProperties": ["partId", "blobId", "type", "name", "cid", "size"],
        },
    )["list"][0]
    return found["htmlBody"] + found["attachments"]


def download(blob_id):
    """The content of one of the test account's blobs, downloaded from the test Stalwart directly."""
    client = mail_client()
    base_url = os.environ["MODESTMAIL_STALWART"]
    session = json.loads(stalwart.http_request("GET", base_url + "/jmap/session", headers=client.auth_headers))
    values = {"accountId": client.account_id, "blobId": blob_id, "name": "file", "type": "application/octet-stream"}
    template = stalwart.with_origin(session["downloadUrl"], base_url)
    url = re.sub(r"\{(\w+)\}", lambda match: urllib.parse.quote(values[match[1]], safe=""), template)
    return stalwart.http_request("GET", url, headers=client.auth_headers)


def png(width, height):
    """A grey PNG image of the given size."""

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    # Each row starts with its filter type, none.
    rows = (b"\x00" + b"\x80" * width) * height
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def seed_message_id(file_name):
    """A seed email's Message-ID, without its angle brackets, as JMAP's messageId gives it."""
    return seed_message(file_name)["Message-ID"].strip().strip("<>")


def seed_keywords(file_name):
    """The keywords dev/seed/index.json gives a seed email."""
    with open(os.path.join(stalwart.SEED_FOLDER, "index.json")) as file:
        entries = json.load(file)
    return next(entry["keywords"] for entry in entries if entry["file"] == file_name)


def get_emails(ids):
    """The test account's emails with these ids, in this order, with their Message-IDs, threads,
    mailboxes and keywords."""
    client = mail_client()
    found = client.call(
        "Email/get",
        {"accountId": client.account_id, "ids": ids, "properties": ["messageId", "threadId", "mailboxIds", "keywords"]},
    )["list"]
    by_id = {message["id"]: message for message in found}
    return [by_id[email_id] for email_id in ids]


def seed_email(file_name):
    """The test account's copy of a seed email, as get_emails gives it."""
    client = mail_client()
    ids = client.call("Email/query", {"accountId": client.account_id, "filter": {"subject": seed_subject(file_name)}})["ids"]
    message_id = seed_message_id(file_name)
    return next(message for message in get_emails(ids) if message["messageId"] == [message_id])


def thread_emails(thread_id):
    """The emails of a thread, oldest first, as get_emails gives them."""
    client = mail_client()
    thread = client.call("Thread/get", {"accountId": client.account_id, "ids": [thread_id]})["list"][0]
    return get_emails(thread["emailIds"])


def set_seen(email_id, seen):
    """Adds the $seen keyword to an email, or removes it, and leaves its other keywords as they are."""
    client = mail_client()
    client.call("Email/set", {"accountId": client.account_id, "update": {email_id: {"keywords/$seen": True if seen else None}}})


@functools.cache
def seed_email_id(file_name):
    """The id of the test account's copy of a seed email, which is the same for the whole run."""
    return seed_email(file_name)["id"]


def restore_seed_seen(file_names):
    """Gives these seed emails back the $seen keyword dev/seed/index.json gives them, or takes it
    away from those it gives none, in one request."""
    client = mail_client()
    update = {
        seed_email_id(file_name): {"keywords/$seen": True if "$seen" in seed_keywords(file_name) else None}
        for file_name in file_names
    }
    client.call("Email/set", {"accountId": client.account_id, "update": update})


def create_email(properties):
    """Creates an email in the test account from these JMAP Email properties, and returns its id."""
    client = mail_client()
    created = client.call("Email/set", {"accountId": client.account_id, "create": {"email": properties}})["created"]
    return created["email"]["id"]


def destroy_email(email_id):
    client = mail_client()
    client.call("Email/set", {"accountId": client.account_id, "destroy": [email_id]})


def create_inbox_email(subject, text, message_id, in_reply_to=None, received_at=None, attachments=None):
    """Creates a plain-text email to the test account in its Inbox, unread, and returns what
    Email/set says of it, such as its id and threadId.

    message_id is the email's Message-ID, without angle brackets. A reply names the Message-ID of
    the email it answers in in_reply_to; it goes in In-Reply-To and References, as mail does.
    received_at, a UTC date such as "2026-12-04T09:00:00Z", is when it arrived; by default, now.
    attachments are JMAP body parts, each naming the blobId of a blob the account has.
    """
    email_to_create = {
        "mailboxIds": {mailbox_ids()["inbox"]: True},
        "keywords": {},
        "from": [{"name": "Casey Test", "email": "casey@example.test"}],
        "to": [{"name": "Alice", "email": USER}],
        "subject": subject,
        "messageId": [message_id],
        "bodyValues": {"text": {"value": text}},
        "textBody": [{"partId": "text", "type": "text/plain"}],
    }
    if in_reply_to is not None:
        email_to_create["inReplyTo"] = [in_reply_to]
        email_to_create["references"] = [in_reply_to]
    if received_at is not None:
        email_to_create["receivedAt"] = received_at
    if attachments is not None:
        email_to_create["attachments"] = attachments
    client = mail_client()
    created = client.call("Email/set", {"accountId": client.account_id, "create": {"email": email_to_create}})["created"]
    return created["email"]


def set_keyword(email_id, keyword, value):
    """Adds a keyword, such as "$seen", to one of the test account's emails, or removes it when
    value is False."""
    client = mail_client()
    patch = {f"keywords/{keyword}": True if value else None}
    client.call("Email/set", {"accountId": client.account_id, "update": {email_id: patch}})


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
        # The page may still be asking the server for something as the test ends: a route handler
        # then fails once the page closes, and would fail the next test instead.
        self.addCleanup(self.page.unroute_all, behavior="ignoreErrors")
        self.page_errors = []
        self.page.on("pageerror", lambda error: self.page_errors.append(str(error)))

    def restore_seed_seen_afterwards(self, file_names):
        """After the test, gives these seed emails back the $seen keyword dev/seed/index.json gives
        them, once the server has answered every Email/set the page sends from now on.

        Opening an unread thread marks it read, and an answer still on its way would undo the
        restore.
        """
        unanswered = set()

        def sent(request):
            if "Email/set" in method_names(request):
                unanswered.add(request)

        def answered(request):
            unanswered.discard(request)

        self.page.on("request", sent)
        self.page.on("requestfinished", answered)
        self.page.on("requestfailed", answered)

        def restore():
            deadline = time.monotonic() + TIMEOUT / 1000
            while unanswered and not self.page.is_closed() and time.monotonic() < deadline:
                self.page.wait_for_timeout(50)
            restore_seed_seen(file_names)

        self.addCleanup(restore)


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
