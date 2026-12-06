"""Replying to and forwarding the emails of the open thread.

Every test that sends sends only to the test account and destroys every email it made afterwards,
by subject, and takes off any keyword it gave a seeded email, so the other tests find only the
seeded mail as it was.
"""

import base64
import json
import quopri
import re
import time
import uuid

from playwright.sync_api import expect

import support

LUNCH_FILE = "02-lunch-tomorrow.eml"
LUNCH = support.seed_subject(LUNCH_FILE)
OFFSITE_AGENDA_ROW_FILE = "06-offsite-agenda-reply-2.eml"
OFFSITE_AGENDA_ROW = support.seed_subject(OFFSITE_AGENDA_ROW_FILE)
OFFSITE_AGENDA_FIRST = support.seed_subject("04-offsite-agenda.eml")
WORKSHOP_FILE = "08-workshop-recap.eml"
WORKSHOP = support.seed_subject(WORKSHOP_FILE)
ROOM_BOOKING_FILE = "29-room-booking.eml"
ROOM_BOOKING = support.seed_subject(ROOM_BOOKING_FILE)
UNREAD_SEED_EMAILS = [LUNCH_FILE, OFFSITE_AGENDA_ROW_FILE]
DISCARD_QUESTION = "Discard this message?"
FIELDS = ("to", "cc", "subject", "body")
SERVER_BUSY = json.dumps({"type": "about:blank", "status": 500, "detail": "Server busy"})
LATIN1_TEXT = "café crème"
THREE_FILES = ["first.txt", "second.txt", "third.txt"]
HTML_TO_TEXT = "async (html) => (await import('./core/plain-text.js')).htmlToText(html)"
# Each of these elements is on lines of its own, with no blank line around it.
LINE_BLOCKS = [
    "address", "article", "aside", "div", "dl", "dt", "dd", "figure", "footer", "form", "header", "main", "nav", "ol",
    "section", "ul",
]
# What htmlToText makes of HTML, for each of its rules: (rule, html, text).
HTML_TO_TEXT_CASES = [
    (
        "skips the head, scripts, styles, templates, noscript, titles and images",
        "<html><head><title>Head title</title><style>p { color: red; }</style></head><body>"
        "<script>document.title = 'ran';</script><template><p>Template</p></template><noscript>No script</noscript>"
        "<title>Body title</title><style>b { color: red; }</style><img src='chart.png' alt='Chart'>Text</body></html>",
        "Text",
    ),
    ("a br breaks the line", "one<br>two<br/>three", "one\ntwo\nthree"),
    (
        "paragraphs, headings and quotes are set apart by blank lines",
        "before<p>Paragraph</p><h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>"
        "<blockquote>Quoted</blockquote>after",
        "before\n\nParagraph\n\nOne\n\nTwo\n\nThree\n\nFour\n\nFive\n\nSix\n\nQuoted\n\nafter",
    ),
    ("a list item starts with a dash", "before<ul><li>one</li><li> two </li></ul><ol><li>three</li></ol>after",
     "before\n- one\n- two\n- three\nafter"),
    ("an hr is a line of three dashes", "above<hr>below", "above\n---\nbelow"),
    (
        "a table's rows are lines, and the cells of a row are separated by two spaces",
        "before<table><tr><th>Item</th><th>Price</th></tr><tr><td> Tea </td><td>3</td><td></td><td>each</td></tr></table>after",
        "before\nItem  Price\nTea  3  each\nafter",
    ),
    ("runs of whitespace collapse to one space", "<p>  lots \n\t of   space  </p>", "lots of space"),
    ("whitespace collapses across elements", "a <b> b </b> <i>c</i>", "a b c"),
    (
        "a pre keeps its text exactly, on lines of its own",
        "before<pre>  09:30  Coffee\n  11:00  <b>Roadmap</b></pre>after",
        "before\n  09:30  Coffee\n  11:00  Roadmap\nafter",
    ),
    (
        "a web or mail link's address follows its text",
        'See <a href="https://example.com/agenda">the agenda</a>, <a href="http://example.com/old">the old one</a> '
        'or ask <a href="mailto:casey@example.test">Casey</a>.',
        "See the agenda <https://example.com/agenda>, the old one <http://example.com/old> "
        "or ask Casey <mailto:casey@example.test>.",
    ),
    ("a link whose text is its address gives the text alone", '<a href="https://example.com/"> https://example.com/ </a>',
     "https://example.com/"),
    (
        "other links give their text alone",
        '<a href="#top">Top</a> <a href="ftp://example.com/">Files</a> <a href="javascript:void(0)">Run</a> <a>Name</a>',
        "Top Files Run Name",
    ),
    ("a link around an image gives its address", 'Logo: <a href="https://example.com/"><img src="logo.png" alt="Logo"></a>',
     "Logo: <https://example.com/>"),
    ("spaces at the ends of lines are removed", "<pre>one   \ntwo  </pre>", "one\ntwo"),
    ("three or more line breaks become two", "one<br><br><br><br>two", "one\n\ntwo"),
    ("the whole is trimmed", "<br><br>  text  <br><br>", "text"),
]


def quote(text):
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\n".join(">" if line == "" else f"> {line}" for line in lines)


def text_of(email):
    return "".join(email["bodyValues"][part["partId"]]["value"] for part in email["textBody"])


def written_address(address):
    """An address of a parsed seed message as the composer writes it."""
    return f"{address.display_name} <{address.addr_spec}>"


def get_emails(ids, properties, **arguments):
    client = support.mail_client()
    return client.call("Email/get", {"accountId": client.account_id, "ids": ids, "properties": properties, **arguments})["list"]


def seeded_email(subject):
    """The seeded email with this subject, with its Message-ID, References, thread and text."""
    [found] = support.emails_with_subject(subject)
    [details] = get_emails([found["id"]], ["messageId", "references", "threadId", "keywords"])
    return {**found, **details}


def remove_keyword(email_id, keyword):
    client = support.mail_client()
    client.call("Email/set", {"accountId": client.account_id, "update": {email_id: {f"keywords/{keyword}": None}}})


def wait_until(page, condition, timeout=support.TIMEOUT):
    """Lets the page run until condition() is true, failing after timeout milliseconds."""
    deadline = time.monotonic() + timeout / 1000
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"Still not true after {timeout} ms")
        page.wait_for_timeout(50)


def wait_for_keyword(email_id, keyword, timeout=10):
    deadline = time.monotonic() + timeout
    while True:
        [found] = get_emails([email_id], ["keywords"])
        if found["keywords"].get(keyword):
            return
        if time.monotonic() > deadline:
            raise AssertionError(f"After {timeout} seconds, the email still had no {keyword}.")
        time.sleep(0.25)


def create_inbox_email(subject, addresses):
    """Creates a plain-text email in the test account's Inbox, with addresses such as from and to."""
    client = support.mail_client()
    email = {
        "mailboxIds": {support.mailbox_ids()["inbox"]: True},
        "keywords": {"$seen": True},
        **addresses,
        "subject": subject,
        "bodyValues": {"body": {"value": "Shall we meet at the ferry at nine?"}},
        "textBody": [{"partId": "body", "type": "text/plain"}],
    }
    client.call("Email/set", {"accountId": client.account_id, "create": {"email": email}})


def email_with_parts(subject, parts):
    """A raw email from Casey to the test account: a line of text, then each of parts, given as its
    header lines and its body, already in the encoding the headers name. Lines end in LF."""
    lines = [
        "From: Casey Test <casey@example.test>",
        f"To: Alice <{support.USER}>",
        f"Subject: {subject}",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="part"',
        "",
        "--part",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Here it is.",
    ]
    for headers, body in parts:
        lines += ["--part", *headers, "", body]
    return "\n".join([*lines, "--part--", ""])


def email_with_an_image_between_html_parts(subject, image):
    """A raw email from Casey to the test account as Apple Mail writes HTML with an image in it: the
    text, or else HTML, then the image, given as base64, then more HTML. Lines end in LF."""
    return "\n".join([
        "From: Casey Test <casey@example.test>",
        f"To: Alice <{support.USER}>",
        f"Subject: {subject}",
        "MIME-Version: 1.0",
        'Content-Type: multipart/alternative; boundary="alternative"',
        "",
        "--alternative",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Here it is.",
        "--alternative",
        'Content-Type: multipart/mixed; boundary="mixed"',
        "",
        "--mixed",
        "Content-Type: text/html; charset=utf-8",
        "",
        "<p>Here it is.</p>",
        "--mixed",
        'Content-Type: image/png; name="photo.png"',
        "Content-Transfer-Encoding: base64",
        "",
        image,
        "--mixed",
        "Content-Type: text/html; charset=utf-8",
        "",
        "<p>Casey</p>",
        "--mixed--",
        "--alternative--",
        "",
    ])


def chart_image():
    """The workshop seed's chart, a PNG, as base64."""
    [chart] = [part for part in support.seed_message(WORKSHOP_FILE).walk() if part.get_content_type() == "image/png"]
    return base64.b64encode(chart.get_content()).decode("ascii")


def text_attachment(name):
    """A part for email_with_parts: a UTF-8 text file attached with this name."""
    headers = [f'Content-Type: text/plain; charset=utf-8; name="{name}"', f'Content-Disposition: attachment; filename="{name}"']
    return headers, f"The text of {name}."


def import_inbox_email(raw):
    """Imports a raw email, its lines ending in LF, into the test account's Inbox, and returns its id."""
    client = support.mail_client()
    blob_id = client.upload(raw.replace("\n", "\r\n").encode("ascii"), "message/rfc822")
    email = {"blobId": blob_id, "mailboxIds": {support.mailbox_ids()["inbox"]: True}, "keywords": {"$seen": True}}
    imported = client.call("Email/import", {"accountId": client.account_id, "emails": {"email": email}})
    return imported["created"]["email"]["id"]


class RepliesTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors, and gives the seed's unread emails
    back their $seen keyword."""

    def setUp(self):
        super().setUp()
        self.restore_seed_seen_afterwards(UNREAD_SEED_EMAILS)

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def composer(self):
        return self.page.locator(".mm-composer")

    def field(self, name):
        return self.composer().locator(f"[name={name}]")

    def expect_title(self, title):
        expect(self.composer()).to_be_visible()
        expect(self.composer()).to_have_attribute("aria-label", title)
        expect(self.composer().locator(".mm-composer-title")).to_have_text(title)

    def message_caret_and_scroll(self):
        return self.field("body").evaluate("(body) => [body.selectionStart, body.selectionEnd, body.scrollTop]")

    def attachment_names(self):
        return self.composer().locator(".mm-composer-attachment-name")

    def date_shown(self, index=0):
        return self.page.locator(".mm-email-date").nth(index).text_content()

    def answer_the_next_question(self, accept, questions):
        def answer(dialog):
            questions.append(dialog.message)
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        self.page.once("dialog", answer)

    def send_to_the_test_account(self):
        self.field("to").fill(support.USER)
        self.composer().locator(".mm-send").click()
        expect(self.composer()).to_be_hidden()

    def record_keyword_requests(self, keyword):
        """The bodies of the page's requests that set this keyword, from now on."""
        bodies = []

        def record(request):
            if request.method == "POST" and f"keywords/{keyword}" in (request.post_data or ""):
                bodies.append(request.post_data)

        self.page.on("request", record)
        return bodies

    def expect_an_empty_new_message(self):
        self.expect_title("New message")
        for name in FIELDS:
            expect(self.field(name)).to_have_value("")
        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)

    def send_a_new_message(self, subject):
        """Sends the composer's new message to the test account, and returns its Sent copy's
        attachments, In-Reply-To and References."""
        self.field("subject").fill(subject)
        self.field("body").fill("A message of its own.")
        self.send_to_the_test_account()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        [sent] = get_emails([sent["id"]], ["attachments", "inReplyTo", "references"])
        return sent


class ActionTests(RepliesTestCase):
    def test_each_email_has_reply_reply_all_and_forward_after_its_header_but_one_that_cant_be_shown(self):
        page = self.page

        def break_the_first_email(route):
            # A thread's request starts with Thread/get; the Inbox's call it after Email/query.
            if route.request.method != "POST" or json.loads(route.request.post_data)["methodCalls"][0][0] != "Thread/get":
                route.fallback()
                return
            response = route.fetch()
            answer = response.json()
            for method, arguments, _ in answer["methodResponses"]:
                if method == "Email/get":
                    for found in arguments["list"]:
                        if found["subject"] == OFFSITE_AGENDA_FIRST:
                            found["receivedAt"] = "not a date"
            route.fulfill(response=response, body=json.dumps(answer))

        page.route(support.JMAP_API, break_the_first_email)
        support.open_inbox(page)
        support.open_thread(page, OFFSITE_AGENDA_ROW)

        emails = page.locator(".mm-email")
        expect(emails).to_have_count(3)
        expect(emails.first.locator(".mm-email-problem")).to_have_count(1)
        expect(emails.first.locator(".mm-email-actions")).to_have_count(0)
        for index in (1, 2):
            email = emails.nth(index)
            expect(email.locator(":scope > .mm-email-header + .mm-email-actions")).to_have_count(1)
            buttons = email.locator(".mm-email-actions > *").evaluate_all(
                "(buttons) => buttons.map((button) => [button.localName, button.type, button.className, button.textContent])"
            )
            self.assertEqual(
                buttons,
                [
                    ["button", "button", "mm-reply", "Reply"],
                    ["button", "button", "mm-reply-all", "Reply all"],
                    ["button", "button", "mm-forward", "Forward"],
                ],
            )

    def test_without_submission_emails_have_no_reply_or_forward_buttons(self):
        def without_submission(route):
            response = route.fetch()
            session = response.json()
            del session["capabilities"][support.JMAP_SUBMISSION]
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", without_submission)
        support.open_inbox(self.page)
        support.open_thread(self.page, OFFSITE_AGENDA_ROW)

        expect(self.page.locator(".mm-email")).to_have_count(3)
        expect(self.page.locator(".mm-email-actions")).to_have_count(0)


class ReplyTests(RepliesTestCase):
    def test_a_reply_quotes_the_sender_and_once_sent_joins_the_thread_and_marks_the_original_answered(self):
        page = self.page
        original = seeded_email(LUNCH)
        subject = f"Re: {LUNCH}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        self.addCleanup(remove_keyword, original["id"], "$answered")
        sender = written_address(support.seed_message(LUNCH_FILE)["From"].addresses[0])
        support.open_inbox(page)
        support.open_thread(page, LUNCH)

        page.locator(".mm-email .mm-reply").click()

        self.expect_title("Reply")
        expect(self.field("to")).to_have_value(sender)
        expect(self.field("cc")).to_have_value("")
        expect(self.field("subject")).to_have_value(subject)
        expect(self.field("body")).to_have_value(f"\n\nOn {self.date_shown()}, {sender} wrote:\n{quote(text_of(original))}")
        expect(self.field("body")).to_be_focused()
        self.assertEqual(self.message_caret_and_scroll(), [0, 0, 0])
        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)

        self.send_to_the_test_account()

        sent, _ = support.wait_until_sent_and_delivered(subject)
        [sent] = get_emails([sent["id"]], ["inReplyTo", "references", "threadId"])
        self.assertEqual(sent["inReplyTo"], original["messageId"])
        self.assertEqual(sent["references"], (original["references"] or []) + original["messageId"])
        self.assertEqual(sent["threadId"], original["threadId"])
        wait_for_keyword(original["id"], "$answered")

    def test_a_reply_is_sent_and_cleared_even_when_marking_the_original_answered_fails(self):
        page = self.page
        original = seeded_email(LUNCH)
        subject = f"Re: {LUNCH}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        self.addCleanup(remove_keyword, original["id"], "$answered")
        refused = []

        def refuse_the_keyword(route):
            if route.request.method == "POST" and "keywords/$answered" in route.request.post_data:
                refused.append(route.request)
                route.fulfill(status=500, content_type="application/problem+json", body=SERVER_BUSY)
            else:
                route.fallback()

        page.route(support.JMAP_API, refuse_the_keyword)
        support.open_inbox(page)
        support.open_thread(page, LUNCH)
        page.locator(".mm-email .mm-reply").click()
        self.expect_title("Reply")

        self.send_to_the_test_account()

        support.wait_until_sent_and_delivered(subject)
        wait_until(page, lambda: refused)
        self.assertEqual(len(refused), 1)
        [found] = get_emails([original["id"]], ["keywords"])
        self.assertNotIn("$answered", found["keywords"])
        page.locator(".mm-compose").click()
        self.expect_title("New message")
        for name in FIELDS:
            expect(self.field(name)).to_have_value("")
        expect(self.composer().locator(".mm-composer-problem")).to_have_count(0)

    def test_after_a_reply_is_discarded_a_new_message_carries_nothing_from_it(self):
        page = self.page
        original = seeded_email(LUNCH)
        subject = f"Replies test {uuid.uuid4()}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        self.addCleanup(remove_keyword, original["id"], "$answered")
        marks = self.record_keyword_requests("$answered")
        questions = []
        support.open_inbox(page)
        support.open_thread(page, LUNCH)
        page.locator(".mm-email .mm-reply").click()
        self.expect_title("Reply")
        self.answer_the_next_question(True, questions)
        self.composer().locator(".mm-discard").click()
        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION])

        page.locator(".mm-compose").click()

        self.expect_an_empty_new_message()
        sent = self.send_a_new_message(subject)
        self.assertEqual(sent["attachments"], [])
        self.assertIsNone(sent["inReplyTo"])
        self.assertIsNone(sent["references"])
        # Time for a keyword request, which nothing on the page waits for.
        page.wait_for_timeout(500)
        self.assertEqual(marks, [])
        [found] = get_emails([original["id"]], ["keywords"])
        self.assertNotIn("$answered", found["keywords"])

    def test_reply_all_goes_to_the_sender_and_every_recipient_but_the_test_account(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, OFFSITE_AGENDA_ROW)

        page.locator(".mm-email").nth(2).locator(".mm-reply-all").click()

        self.expect_title("Reply all")
        expect(self.field("to")).to_have_value("Jordan Example <jordan@example.test>, Casey Test <casey@example.test>")
        expect(self.field("cc")).to_have_value("")
        expect(self.field("subject")).to_have_value(OFFSITE_AGENDA_ROW)
        expect(self.field("body")).to_have_value(
            re.compile(f"^\n\nOn {re.escape(self.date_shown(2))}, Jordan Example <jordan@example.test> wrote:\n> Good idea, swapped.")
        )
        for name in ("to", "cc"):
            self.assertNotIn(support.USER, self.field(name).input_value())

    def test_a_reply_to_the_test_accounts_own_email_goes_to_that_emails_recipients(self):
        page = self.page
        subject = f"Replies test {uuid.uuid4()}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        create_inbox_email(
            subject,
            {
                "from": [{"name": "Alice", "email": support.USER}],
                "to": [{"name": "Casey Test", "email": "casey@example.test"}, {"name": None, "email": "dana@example.test"}],
                "replyTo": [{"name": None, "email": "replies@example.test"}],
            },
        )
        support.open_inbox(page)
        support.open_thread(page, subject)

        page.locator(".mm-email .mm-reply").click()

        self.expect_title("Reply")
        expect(self.field("to")).to_have_value("Casey Test <casey@example.test>, dana@example.test")
        expect(self.field("cc")).to_have_value("")
        expect(self.field("subject")).to_have_value(f"Re: {subject}")

    def test_a_reply_to_an_html_email_quotes_its_text(self):
        page = self.page
        html = support.seed_message(ROOM_BOOKING_FILE).get_content()
        blocks = re.findall(r"<(h1|h2|p)\b[^>]*>(.*?)</\1>", html)
        text = "\n\n".join(re.sub(r"<[^>]+>", "", content) for _, content in blocks)
        sender = written_address(support.seed_message(ROOM_BOOKING_FILE)["From"].addresses[0])
        support.open_inbox(page)
        support.open_thread(page, ROOM_BOOKING)

        page.locator(".mm-email .mm-reply").click()

        self.expect_title("Reply")
        expect(self.field("body")).to_have_value(f"\n\nOn {self.date_shown()}, {sender} wrote:\n{quote(text)}")
        self.assertTrue(self.field("body").evaluate("(body) => body.scrollHeight > body.clientHeight"))
        self.assertEqual(self.message_caret_and_scroll(), [0, 0, 0])

    def test_html_to_text_follows_each_rule(self):
        support.open_app(self.page)
        cases = HTML_TO_TEXT_CASES + [
            (f"a {tag} is on lines of its own", f"before<{tag}>inside</{tag}>after", "before\ninside\nafter")
            for tag in LINE_BLOCKS
        ]
        for rule, html, text in cases:
            with self.subTest(rule):
                self.assertEqual(self.page.evaluate(HTML_TO_TEXT, html), text)

    def test_reply_asks_before_replacing_a_written_message_and_keeps_it_when_told_no(self):
        page = self.page
        questions = []
        support.open_inbox(page)
        support.open_thread(page, LUNCH)
        page.locator(".mm-compose").click()
        values = {"to": "casey@example.test", "cc": "", "subject": "Plans for Saturday", "body": "Shall we meet at nine?"}
        for name in FIELDS:
            self.field(name).fill(values[name])
        self.field("body").evaluate("(body) => body.setSelectionRange(5, 5)")
        # The open composer covers the reply button, so a click from page script stands in for a
        # plugin opening a reply while a message is being written.
        reply = page.locator(".mm-email .mm-reply")

        self.answer_the_next_question(False, questions)
        reply.evaluate("(button) => button.click()")

        self.expect_title("New message")
        for name in FIELDS:
            expect(self.field(name)).to_have_value(values[name])
        self.assertEqual(questions, [DISCARD_QUESTION])
        self.assertEqual(self.message_caret_and_scroll()[:2], [5, 5])

        self.answer_the_next_question(True, questions)
        reply.evaluate("(button) => button.click()")

        self.expect_title("Reply")
        expect(self.field("subject")).to_have_value(f"Re: {LUNCH}")
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])


class ForwardTests(RepliesTestCase):
    def test_a_forward_carries_the_email_and_its_attachments_and_once_sent_marks_the_original_forwarded(self):
        page = self.page
        original = seeded_email(WORKSHOP)
        subject = f"Fwd: {WORKSHOP}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        self.addCleanup(remove_keyword, original["id"], "$forwarded")
        seed = support.seed_message(WORKSHOP_FILE)
        [notes] = [part for part in seed.iter_attachments() if part.get_filename() == "notes.txt"]
        support.open_inbox(page)
        support.open_thread(page, WORKSHOP)

        page.locator(".mm-email .mm-forward").click()

        self.expect_title("Forward")
        expect(self.field("to")).to_have_value("")
        expect(self.field("to")).to_be_focused()
        expect(self.field("cc")).to_have_value("")
        expect(self.field("subject")).to_have_value(subject)
        expect(self.field("body")).to_have_value(
            "\n\n---------- Forwarded message ----------\n"
            f"From: {written_address(seed['From'].addresses[0])}\n"
            f"Date: {self.date_shown()}\n"
            f"Subject: {WORKSHOP}\n"
            f"To: {written_address(seed['To'].addresses[0])}\n"
            "\n"
            "Hi Alice,\n\n"
            "Thanks for coming to the workshop. Here is the chart we sketched at the end:\n\n"
            "My notes are attached.\n\n"
            "Casey"
        )
        self.assertEqual(self.message_caret_and_scroll()[:2], [0, 0])
        expect(self.attachment_names()).to_have_text(["Attachment", "notes.txt"])
        removes = self.composer().locator(".mm-composer-attachment-remove")
        self.assertEqual(
            removes.evaluate_all("(buttons) => buttons.map((button) => [button.getAttribute('aria-label'), button.textContent])"),
            [["Remove Attachment", "Remove"], ["Remove notes.txt", "Remove"]],
        )

        removes.first.click()

        expect(self.attachment_names()).to_have_text(["notes.txt"])
        self.send_to_the_test_account()
        sent, delivered = support.wait_until_sent_and_delivered(subject)
        [sent] = get_emails([sent["id"]], ["inReplyTo", "references"])
        self.assertIsNone(sent["inReplyTo"])
        self.assertIsNone(sent["references"])
        [delivered] = get_emails([delivered["id"]], ["attachments", "bodyValues"], fetchAllBodyValues=True)
        self.assertEqual([[part["name"], part["type"]] for part in delivered["attachments"]], [["notes.txt", "text/plain"]])
        content = delivered["bodyValues"][delivered["attachments"][0]["partId"]]["value"]
        self.assertEqual(content.replace("\r\n", "\n"), notes.get_content())
        wait_for_keyword(original["id"], "$forwarded")

    def test_after_a_forward_is_sent_a_new_message_carries_nothing_from_it(self):
        page = self.page
        original = seeded_email(WORKSHOP)
        forward_subject = f"Fwd: {WORKSHOP}"
        subject = f"Replies test {uuid.uuid4()}"
        for sent_subject in (forward_subject, subject):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        self.addCleanup(remove_keyword, original["id"], "$forwarded")
        marks = self.record_keyword_requests("$forwarded")
        support.open_inbox(page)
        support.open_thread(page, WORKSHOP)
        page.locator(".mm-email .mm-forward").click()
        expect(self.attachment_names()).to_have_text(["Attachment", "notes.txt"])
        self.send_to_the_test_account()
        support.wait_until_sent_and_delivered(forward_subject)
        wait_for_keyword(original["id"], "$forwarded")

        page.locator(".mm-compose").click()

        self.expect_an_empty_new_message()
        sent = self.send_a_new_message(subject)
        self.assertEqual(sent["attachments"], [])
        self.assertIsNone(sent["inReplyTo"])
        self.assertIsNone(sent["references"])
        # Time for a second keyword request, which nothing on the page waits for.
        page.wait_for_timeout(500)
        self.assertEqual(len(marks), 1)

    def test_a_forwarded_text_attachment_keeps_its_charset(self):
        page = self.page
        subject = f"Replies test {uuid.uuid4()}"
        for sent_subject in (subject, f"Fwd: {subject}"):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        menu = (
            [
                'Content-Type: text/plain; charset=iso-8859-1; name="menu.txt"',
                "Content-Transfer-Encoding: quoted-printable",
                'Content-Disposition: attachment; filename="menu.txt"',
            ],
            quopri.encodestring(LATIN1_TEXT.encode("iso-8859-1")).decode("ascii"),
        )
        import_inbox_email(email_with_parts(subject, [menu]))
        support.open_inbox(page)
        support.open_thread(page, subject)
        page.locator(".mm-email .mm-forward").click()
        expect(self.attachment_names()).to_have_text(["menu.txt"])

        self.send_to_the_test_account()

        _, delivered = support.wait_until_sent_and_delivered(f"Fwd: {subject}")
        [delivered] = get_emails([delivered["id"]], ["attachments", "bodyValues"], fetchAllBodyValues=True)
        [attachment] = delivered["attachments"]
        self.assertEqual([attachment["name"], attachment["type"]], ["menu.txt", "text/plain"])
        self.assertEqual(attachment["charset"].lower(), "iso-8859-1")
        text = delivered["bodyValues"][attachment["partId"]]
        self.assertEqual(text["value"], LATIN1_TEXT)
        self.assertFalse(text["isEncodingProblem"])

    def test_a_forward_carries_an_image_in_the_emails_body(self):
        page = self.page
        subject = f"Replies test {uuid.uuid4()}"
        for sent_subject in (subject, f"Fwd: {subject}"):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        photo = (['Content-Type: image/png; name="photo.png"', "Content-Transfer-Encoding: base64"], chart_image())
        original_id = import_inbox_email(email_with_parts(subject, [photo]))
        [original] = get_emails([original_id], ["htmlBody", "attachments"])
        # With no Content-Disposition, the image is part of the body, not an attachment.
        self.assertEqual([part["type"] for part in original["htmlBody"]], ["text/plain", "image/png"])
        self.assertEqual(original["attachments"], [])
        support.open_inbox(page)
        support.open_thread(page, subject)
        page.locator(".mm-email .mm-forward").click()
        expect(self.attachment_names()).to_have_text(["photo.png"])

        self.send_to_the_test_account()

        _, delivered = support.wait_until_sent_and_delivered(f"Fwd: {subject}")
        [delivered] = get_emails([delivered["id"]], ["attachments"])
        self.assertEqual(
            [[part["name"], part["type"], part["size"]] for part in delivered["attachments"]],
            [["photo.png", "image/png", original["htmlBody"][1]["size"]]],
        )

    def test_a_forward_carries_an_image_in_both_the_body_and_the_attachments_once(self):
        page = self.page
        subject = f"Replies test {uuid.uuid4()}"
        for sent_subject in (subject, f"Fwd: {subject}"):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        original_id = import_inbox_email(email_with_an_image_between_html_parts(subject, chart_image()))
        [original] = get_emails([original_id], ["htmlBody", "attachments"])
        [image] = [part for part in original["htmlBody"] if part["type"] == "image/png"]
        self.assertEqual([part["partId"] for part in original["attachments"]], [image["partId"]])
        support.open_inbox(page)
        support.open_thread(page, subject)
        page.locator(".mm-email .mm-forward").click()
        expect(self.attachment_names()).to_have_text(["photo.png"])

        self.send_to_the_test_account()

        _, delivered = support.wait_until_sent_and_delivered(f"Fwd: {subject}")
        [delivered] = get_emails([delivered["id"]], ["attachments"])
        self.assertEqual(
            [[part["name"], part["type"], part["size"]] for part in delivered["attachments"]],
            [["photo.png", "image/png", image["size"]]],
        )

    def forward_an_email_with_three_attachments(self):
        """Opens the forward of a new email whose attachments are THREE_FILES, and returns the
        forward's subject."""
        subject = f"Replies test {uuid.uuid4()}"
        for sent_subject in (subject, f"Fwd: {subject}"):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        import_inbox_email(email_with_parts(subject, [text_attachment(name) for name in THREE_FILES]))
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)
        self.page.locator(".mm-email .mm-forward").click()
        expect(self.attachment_names()).to_have_text(THREE_FILES)
        return f"Fwd: {subject}"

    def remove_button(self, name):
        return self.composer().get_by_role("button", name=f"Remove {name}", exact=True)

    def test_removing_an_attachment_moves_focus_to_the_next_ones_remove_button(self):
        self.forward_an_email_with_three_attachments()

        self.remove_button("second.txt").click()

        expect(self.attachment_names()).to_have_text(["first.txt", "third.txt"])
        expect(self.remove_button("third.txt")).to_be_focused()

    def test_removing_the_last_attachment_moves_focus_to_the_previous_ones_remove_button(self):
        self.forward_an_email_with_three_attachments()

        self.remove_button("third.txt").click()

        expect(self.attachment_names()).to_have_text(["first.txt", "second.txt"])
        expect(self.remove_button("second.txt")).to_be_focused()

    def test_removing_the_only_attachment_moves_focus_to_the_message_where_control_enter_sends(self):
        subject = self.forward_an_email_with_three_attachments()
        self.field("to").fill(support.USER)
        for name in ("third.txt", "second.txt"):
            self.remove_button(name).click()
        expect(self.attachment_names()).to_have_text(["first.txt"])

        self.remove_button("first.txt").click()

        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)
        expect(self.field("body")).to_be_focused()
        self.page.keyboard.press("Control+Enter")
        expect(self.composer()).to_be_hidden()
        _, delivered = support.wait_until_sent_and_delivered(subject)
        [delivered] = get_emails([delivered["id"]], ["attachments"])
        self.assertEqual(delivered["attachments"], [])

    def test_attachments_cant_be_removed_while_sending_and_a_failed_send_doesnt_mark_the_original(self):
        page = self.page
        original = seeded_email(WORKSHOP)
        subject = f"Fwd: {WORKSHOP}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        self.addCleanup(remove_keyword, original["id"], "$forwarded")
        held = []

        def hold_the_submission(route):
            if route.request.method == "POST" and "EmailSubmission/set" in route.request.post_data:
                held.append(route)
            else:
                route.fallback()

        page.route(support.JMAP_API, hold_the_submission)
        support.open_inbox(page)
        support.open_thread(page, WORKSHOP)
        page.locator(".mm-email .mm-forward").click()
        self.field("to").fill(support.USER)
        self.composer().locator(".mm-send").click()
        wait_until(page, lambda: held)
        self.assertEqual(len(held), 1)

        removes = self.composer().locator(".mm-composer-attachment-remove")
        expect(removes).to_have_count(2)
        for index in range(2):
            expect(removes.nth(index)).to_have_attribute("aria-disabled", "true")
        removes.first.click(force=True)
        expect(self.attachment_names()).to_have_text(["Attachment", "notes.txt"])

        held[0].fulfill(status=500, content_type="application/problem+json", body=SERVER_BUSY)
        expect(self.composer().locator(".mm-composer-problem")).to_contain_text("Server busy")
        for index in range(2):
            expect(removes.nth(index)).not_to_have_attribute("aria-disabled", "true")
        # Time for a keyword request, which nothing on the page waits for.
        page.wait_for_timeout(500)
        [found] = get_emails([original["id"]], ["keywords"])
        self.assertNotIn("$forwarded", found["keywords"])
