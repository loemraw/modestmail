"""Attaching files of your own to an email in the composer, with Attach files or by dropping them
on the composer. Each file is uploaded as soon as it is added, and sent as an attachment.

Every test that sends sends only to the test account, under a subject of its own, and destroys
every copy afterwards, so the other tests find only the seeded mail.
"""

import base64
import json
import re
import time
import uuid

from playwright.sync_api import expect

import support

CORE = "urn:ietf:params:jmap:core"
UPLOADS = "**/jmap/upload/**"
ABORTED = "net::ERR_ABORTED"
DISCARD_QUESTION = "Discard this message?"
NOTES = b"Notes from the ferry.\r\nBack by nine.\r\n"
CHART = support.png(4, 3)
DISK_FULL = json.dumps({"type": "about:blank", "status": 500, "detail": "The disk is full."})
DROPPING = re.compile(r"\bis-dropping\b")
UPLOADING = re.compile(r"\bis-uploading\b")
FAILED = re.compile(r"\bis-failed\b")
THREE_FILES = [
    ("first.txt", "text/plain", b"The first file.\r\n"),
    ("second.txt", "text/plain", b"The second file.\r\n"),
    ("third.txt", "text/plain", b"The third file.\r\n"),
]
# A DataTransfer holding files, each given as [name, type, content in base64].
FILES_TRANSFER = """(files) => {
    const transfer = new DataTransfer();
    for (const [name, type, content] of files) {
        const bytes = Uint8Array.from(atob(content), (character) => character.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
    }
    return transfer;
}"""
TEXT_TRANSFER = """(text) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    return transfer;
}"""
# Dispatches a drag event at the element target selects, its relatedTarget the element related
# selects, if any. Returns whether the page prevented its default.
DISPATCH_DRAG = """([target, type, transfer, related]) => {
    const event = new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        dataTransfer: transfer,
        relatedTarget: related === null ? null : document.querySelector(related),
    });
    return !document.querySelector(target).dispatchEvent(event);
}"""
# What the browser does when its file picker is closed without a file.
CLOSE_PICKER = """(input) => { input.dispatchEvent(new Event("cancel", { bubbles: true })); }"""


def unique_subject():
    return f"Attaching test {uuid.uuid4()}"


def is_upload(request):
    return request.method == "POST" and "/jmap/upload/" in request.url


def change_session(page, change):
    """Calls change(session) on the JMAP session the page gets, to edit in place."""

    def edit(route):
        response = route.fetch()
        session = response.json()
        change(session)
        route.fulfill(response=response, body=json.dumps(session))

    page.route("**/.well-known/jmap", edit)


def attachments_of(email_id):
    """The test account's email's attachments, each with its blobId, name and type."""
    client = support.mail_client()
    [found] = client.call(
        "Email/get",
        {"accountId": client.account_id, "ids": [email_id], "properties": ["attachments"], "bodyProperties": ["blobId", "name", "type"]},
    )["list"]
    return found["attachments"]


def names_and_types(attachments):
    return [[part["name"], part["type"]] for part in attachments]


def email_with_an_attachment(subject):
    """A raw email from Casey to the test account, with a text file attached as agenda.txt."""
    return "\r\n".join([
        "From: Casey Test <casey@example.test>",
        f"To: Alice <{support.USER}>",
        f"Subject: {subject}",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="part"',
        "",
        "--part",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "The agenda is attached.",
        "--part",
        'Content-Type: text/plain; charset=utf-8; name="agenda.txt"',
        'Content-Disposition: attachment; filename="agenda.txt"',
        "",
        "Ferry at nine.",
        "--part--",
        "",
    ]).encode("ascii")


class AttachingTests(support.PageTestCase):
    """Every test also checks that the page raised no errors."""

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def composer(self):
        return self.page.locator(".mm-composer")

    def attach_button(self):
        return self.composer().locator(".mm-attach")

    def send_button(self):
        return self.composer().locator(".mm-send")

    def entries(self):
        return self.composer().locator(".mm-composer-attachment")

    def names(self):
        return self.composer().locator(".mm-composer-attachment-name")

    def statuses(self):
        return self.composer().locator(".mm-composer-attachment-status")

    def problem(self):
        return self.composer().locator(".mm-composer-problem")

    def remove_button(self, name):
        return self.composer().get_by_role("button", name=f"Remove {name}", exact=True)

    def own_subject(self):
        """A subject for this test alone; every email with it is destroyed after the test."""
        subject = unique_subject()
        self.addCleanup(support.destroy_emails_with_subject, subject)
        return subject

    def open_composer(self):
        support.open_app(self.page)
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()

    def write(self, subject):
        self.composer().locator("[name=to]").fill(support.USER)
        self.composer().locator("[name=subject]").fill(subject)
        self.composer().locator("[name=body]").fill("The files are attached.")

    def attach(self, files):
        """Chooses files, given as (name, type, content), with Attach files."""
        with self.page.expect_file_chooser() as chooser:
            self.attach_button().click()
        self.assertTrue(chooser.value.is_multiple())
        chooser.value.set_files([{"name": name, "mimeType": type, "buffer": content} for name, type, content in files])

    def send(self):
        self.send_button().click()
        expect(self.composer()).to_be_hidden()

    def files_transfer(self, files):
        """A DataTransfer in the page holding files, given as (name, type, content)."""
        encoded = [[name, type, base64.b64encode(content).decode("ascii")] for name, type, content in files]
        return self.page.evaluate_handle(FILES_TRANSFER, encoded)

    def close_picker_without_a_file(self):
        """Closes the file picker of Attach files without choosing a file, the way the browser
        reports it: a cancel event that bubbles from the file input."""
        self.composer().locator("input[type=file]").evaluate(CLOSE_PICKER)

    def drag(self, event_type, transfer, target=".mm-composer", related=None):
        """Dispatches a drag event carrying transfer at target, and returns whether the page
        prevented its default."""
        return self.page.evaluate(DISPATCH_DRAG, [target, event_type, transfer, related])

    def record_requests(self):
        """Every request the page makes from now on."""
        requests = []
        self.page.on("request", lambda request: requests.append(request))
        return requests

    def hold_uploads(self):
        """The routes of the page's uploads from now on, each held until the test lets it through."""
        held = []
        self.page.route(UPLOADS, lambda route: held.append(route))
        return held

    def record_failed_uploads(self):
        """How each of the page's uploads that fails from now on failed, such as "net::ERR_ABORTED"."""
        failures = []
        self.page.on("requestfailed", lambda request: is_upload(request) and failures.append(request.failure))
        return failures

    def record_questions(self, *answers):
        """The messages of the page's next confirm dialogs, each answered with the next of answers:
        True for yes, False for no."""
        questions = []
        remaining = list(answers)

        def answer(dialog):
            questions.append(dialog.message)
            if remaining.pop(0):
                dialog.accept()
            else:
                dialog.dismiss()

        self.page.on("dialog", answer)
        return questions

    def wait_until(self, condition):
        """Lets the page run until condition() is true, failing after the tests' timeout."""
        deadline = time.monotonic() + support.TIMEOUT / 1000
        while not condition():
            if time.monotonic() > deadline:
                raise AssertionError(f"Still not true after {support.TIMEOUT} ms")
            self.page.wait_for_timeout(50)

    def assert_nothing_created(self, requests):
        calls = [name for request in requests for name in support.method_names(request)]
        self.assertNotIn("EmailSubmission/set", calls)
        created = [
            request for request in requests
            if "Email/set" in support.method_names(request) and '"create"' in request.post_data
        ]
        self.assertEqual(created, [])

    def test_files_chosen_with_attach_files_are_sent_with_their_names_types_and_content(self):
        subject = self.own_subject()
        self.open_composer()
        actions = self.composer().locator(".mm-composer-actions > *")
        self.assertEqual(
            actions.evaluate_all("(parts) => parts.map((part) => [part.localName, part.className, part.type, part.hidden])"),
            [["button", "mm-send", "submit", False], ["button", "mm-attach", "button", False], ["input", "", "file", True],
             ["button", "mm-discard", "button", False]],
        )
        expect(self.attach_button()).to_have_text("Attach files")
        self.write(subject)

        self.attach([("notes.txt", "text/plain", NOTES), ("chart.png", "image/png", CHART)])

        expect(self.names()).to_have_text(["notes.txt", "chart.png"])
        expect(self.statuses()).to_have_count(0)
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        attachments = attachments_of(sent["id"])
        self.assertEqual(names_and_types(attachments), [["notes.txt", "text/plain"], ["chart.png", "image/png"]])
        self.assertEqual([support.download(part["blobId"]) for part in attachments], [NOTES, CHART])

    def test_a_file_dropped_on_the_composer_is_attached_and_sent(self):
        subject = self.own_subject()
        self.open_composer()
        self.write(subject)
        transfer = self.files_transfer([("dropped.txt", "text/plain", NOTES)])

        self.assertTrue(self.drag("dragenter", transfer))
        self.assertTrue(self.drag("dragover", transfer))
        expect(self.composer()).to_have_class(DROPPING)
        # Moving onto the message is still over the composer; leaving the composer isn't.
        self.drag("dragleave", transfer, related=".mm-composer [name=body]")
        expect(self.composer()).to_have_class(DROPPING)
        self.drag("dragleave", transfer)
        expect(self.composer()).not_to_have_class(DROPPING)
        self.assertTrue(self.drag("dragenter", transfer, target=".mm-composer [name=body]"))
        self.assertTrue(self.drag("dragover", transfer, target=".mm-composer [name=body]"))
        expect(self.composer()).to_have_class(DROPPING)
        self.assertTrue(self.drag("drop", transfer))

        expect(self.composer()).not_to_have_class(DROPPING)
        expect(self.names()).to_have_text(["dropped.txt"])
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        attachments = attachments_of(sent["id"])
        self.assertEqual(names_and_types(attachments), [["dropped.txt", "text/plain"]])
        self.assertEqual(support.download(attachments[0]["blobId"]), NOTES)

    def test_text_dragged_over_the_message_is_left_to_the_message(self):
        self.open_composer()
        transfer = self.page.evaluate_handle(TEXT_TRANSFER, "Shall we meet at nine?")

        for event_type in ("dragenter", "dragover"):
            self.assertFalse(self.drag(event_type, transfer, target=".mm-composer [name=body]"), event_type)
            expect(self.composer()).not_to_have_class(DROPPING)
        self.assertFalse(self.drag("drop", transfer, target=".mm-composer [name=body]"))

        expect(self.composer()).not_to_have_class(DROPPING)
        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)

    def test_a_file_larger_than_the_servers_limit_isnt_uploaded_and_stops_sending_until_removed(self):
        subject = self.own_subject()
        change_session(self.page, lambda session: session["capabilities"][CORE].update(maxSizeUpload=1000))
        requests = self.record_requests()
        self.open_composer()
        self.write(subject)

        self.attach([("big.bin", "application/octet-stream", bytes(5000))])

        expect(self.entries()).to_have_class(FAILED)
        expect(self.statuses()).to_have_text(["Too large: the mail server takes files up to 1 kB."])
        self.send_button().click()
        expect(self.problem()).to_have_text("These files couldn't be attached: big.bin. Remove them to send.")
        expect(self.send_button()).to_have_text("Send")
        expect(self.composer()).to_be_visible()
        self.page.wait_for_timeout(500)
        self.assert_nothing_created(requests)

        self.remove_button("big.bin").click()
        self.send()

        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(attachments_of(sent["id"]), [])
        self.assertEqual([request for request in requests if is_upload(request)], [])

    def test_an_upload_the_server_refuses_shows_its_detail_and_stops_sending(self):
        subject = self.own_subject()
        self.page.route(UPLOADS, lambda route: route.fulfill(status=500, content_type="application/problem+json", body=DISK_FULL))
        requests = self.record_requests()
        self.open_composer()
        self.write(subject)

        self.attach([("notes.txt", "text/plain", NOTES)])

        expect(self.entries()).to_have_class(FAILED)
        expect(self.statuses()).to_have_text(["Couldn't upload: The disk is full."])
        self.send_button().click()
        expect(self.problem()).to_have_text("These files couldn't be attached: notes.txt. Remove them to send.")
        expect(self.send_button()).to_have_text("Send")
        self.page.wait_for_timeout(500)
        self.assert_nothing_created(requests)
        self.assertEqual(support.emails_with_subject(subject), [])

    def test_send_waits_for_an_upload_and_then_sends_the_file(self):
        subject = self.own_subject()
        held = self.hold_uploads()
        requests = self.record_requests()
        self.open_composer()
        self.write(subject)
        self.attach([("notes.txt", "text/plain", NOTES)])
        self.wait_until(lambda: held)
        expect(self.entries()).to_have_class(UPLOADING)
        expect(self.statuses()).to_have_text(["Uploading…"])

        self.send_button().click()

        expect(self.send_button()).to_have_text("Sending…")
        expect(self.attach_button()).to_have_attribute("aria-disabled", "true")
        self.page.wait_for_timeout(500)
        self.assertEqual([request for request in requests if "Email/set" in support.method_names(request)], [])
        held[0].fallback()
        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        attachments = attachments_of(sent["id"])
        self.assertEqual(names_and_types(attachments), [["notes.txt", "text/plain"]])
        self.assertEqual(support.download(attachments[0]["blobId"]), NOTES)

    def test_a_file_removed_while_it_uploads_stops_uploading_and_isnt_sent(self):
        subject = self.own_subject()
        held = self.hold_uploads()
        failures = self.record_failed_uploads()
        self.open_composer()
        self.write(subject)
        self.attach([("notes.txt", "text/plain", NOTES)])
        self.wait_until(lambda: held)
        expect(self.entries()).to_have_class(UPLOADING)

        self.remove_button("notes.txt").click()

        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)
        self.wait_until(lambda: failures)
        self.assertEqual(failures, [ABORTED])
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(attachments_of(sent["id"]), [])

    def test_discarding_a_message_that_holds_only_a_file_asks_first_and_stops_its_upload(self):
        held = self.hold_uploads()
        failures = self.record_failed_uploads()
        questions = self.record_questions(False, True)
        self.open_composer()
        self.attach([("notes.txt", "text/plain", NOTES)])
        self.wait_until(lambda: held)

        self.page.keyboard.press("Escape")

        expect(self.composer()).to_be_visible()
        expect(self.names()).to_have_text(["notes.txt"])
        self.assertEqual(failures, [])
        self.composer().locator(".mm-discard").click()
        expect(self.composer()).to_be_hidden()
        self.wait_until(lambda: failures)
        self.assertEqual(failures, [ABORTED])
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])

    def test_closing_the_file_picker_without_a_file_keeps_the_composer_open_with_its_text_and_files(self):
        questions = self.record_questions(False)
        self.open_composer()
        self.composer().locator("[name=body]").fill("The files are attached.")
        self.attach([("notes.txt", "text/plain", NOTES)])
        expect(self.names()).to_have_text(["notes.txt"])

        self.close_picker_without_a_file()

        expect(self.composer()).to_be_visible()
        expect(self.composer().locator("[name=body]")).to_have_value("The files are attached.")
        expect(self.names()).to_have_text(["notes.txt"])
        self.assertEqual(questions, [])

    def test_closing_the_file_picker_without_a_file_leaves_an_empty_composer_open(self):
        questions = self.record_questions(False)
        self.open_composer()

        self.close_picker_without_a_file()

        expect(self.composer()).to_be_visible()
        self.assertEqual(questions, [])

    def test_a_reply_opened_over_a_message_that_holds_only_a_file_asks_first_and_stops_its_upload(self):
        subject = unique_subject()
        self.addCleanup(support.destroy_emails_with_subject, subject)
        support.import_email(email_with_an_attachment(subject))
        held = self.hold_uploads()
        failures = self.record_failed_uploads()
        questions = self.record_questions(True)
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)
        self.page.locator(".mm-compose").click()
        self.attach([("notes.txt", "text/plain", NOTES)])
        self.wait_until(lambda: held)

        # The open composer covers the reply button, so a click from page script stands in for a
        # plugin opening a reply over a message that holds a file.
        self.page.locator(".mm-email .mm-reply").evaluate("(button) => button.click()")

        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)
        self.wait_until(lambda: failures)
        self.assertEqual(failures, [ABORTED])
        self.assertEqual(questions, [DISCARD_QUESTION])

    def test_while_sending_attach_files_opens_no_file_chooser_and_a_dropped_file_attaches_nothing(self):
        subject = self.own_subject()
        held = self.hold_uploads()
        self.open_composer()
        self.write(subject)
        self.attach([("notes.txt", "text/plain", NOTES)])
        self.wait_until(lambda: held)
        self.send_button().click()
        expect(self.send_button()).to_have_text("Sending…")
        choosers = []
        self.page.on("filechooser", lambda chooser: choosers.append(chooser))

        self.attach_button().click(force=True)
        transfer = self.files_transfer([("dropped.txt", "text/plain", NOTES)])
        for event_type in ("dragenter", "dragover"):
            self.assertTrue(self.drag(event_type, transfer), event_type)
            expect(self.composer()).not_to_have_class(DROPPING)
        self.assertTrue(self.drag("drop", transfer))

        self.page.wait_for_timeout(500)
        self.assertEqual(choosers, [])
        expect(self.names()).to_have_text(["notes.txt"])
        held[0].fallback()
        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(names_and_types(attachments_of(sent["id"])), [["notes.txt", "text/plain"]])

    def test_a_file_without_a_type_is_uploaded_and_sent_as_application_octet_stream(self):
        subject = self.own_subject()
        requests = self.record_requests()
        self.open_composer()
        self.write(subject)
        transfer = self.files_transfer([("notes", "", NOTES)])

        self.drag("dragenter", transfer)
        self.drag("dragover", transfer)
        self.drag("drop", transfer)

        expect(self.names()).to_have_text(["notes"])
        expect(self.statuses()).to_have_count(0)
        [upload] = [request for request in requests if is_upload(request)]
        self.assertEqual(upload.headers["content-type"], "application/octet-stream")
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        attachments = attachments_of(sent["id"])
        self.assertEqual(names_and_types(attachments), [["notes", "application/octet-stream"]])
        self.assertEqual(support.download(attachments[0]["blobId"]), NOTES)

    def test_an_upload_the_server_refuses_with_401_says_to_reload_and_sign_in_again(self):
        self.page.route(UPLOADS, lambda route: route.fulfill(status=401))
        self.open_composer()

        self.attach([("notes.txt", "text/plain", NOTES)])

        expect(self.entries()).to_have_class(FAILED)
        expect(self.statuses()).to_have_text(["Couldn't upload: The mail server refused the request. Reload the page and sign in again."])

    def test_an_upload_finishing_leaves_the_focus_on_the_remove_button_it_was_on(self):
        held = self.hold_uploads()
        self.open_composer()
        self.attach(THREE_FILES[:2])
        self.wait_until(lambda: len(held) == 2)
        self.remove_button("second.txt").focus()
        [first] = [route for route in held if route.request.post_data_buffer == THREE_FILES[0][2]]

        first.fallback()

        expect(self.statuses()).to_have_text(["Uploading…"])
        expect(self.remove_button("second.txt")).to_be_focused()

    def test_with_a_limit_of_one_upload_at_a_time_files_upload_one_after_another(self):
        subject = self.own_subject()
        change_session(self.page, lambda session: session["capabilities"][CORE].update(maxConcurrentUpload=1))
        held = self.hold_uploads()
        self.open_composer()
        self.write(subject)

        self.attach(THREE_FILES)

        for count, (_, _, content) in enumerate(THREE_FILES, start=1):
            self.wait_until(lambda: len(held) >= count)
            # Time for another upload to start, which only a broken limit would allow.
            self.page.wait_for_timeout(500)
            self.assertEqual(len(held), count)
            self.assertEqual(held[-1].request.post_data_buffer, content)
            held[-1].fallback()
        expect(self.statuses()).to_have_count(0)
        expect(self.names()).to_have_text([name for name, _, _ in THREE_FILES])
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(names_and_types(attachments_of(sent["id"])), [[name, type] for name, type, _ in THREE_FILES])

    def test_without_an_upload_url_there_is_no_attach_files_and_a_dropped_file_attaches_nothing(self):
        change_session(self.page, lambda session: session.pop("uploadUrl"))
        self.open_composer()
        expect(self.attach_button()).to_have_count(0)
        expect(self.composer().locator("input[type=file]")).to_have_count(0)
        transfer = self.files_transfer([("notes.txt", "text/plain", NOTES)])

        for event_type in ("dragenter", "dragover"):
            self.assertTrue(self.drag(event_type, transfer), event_type)
            expect(self.composer()).not_to_have_class(DROPPING)
        # Taken, or the browser would open the file in place of the page.
        self.assertTrue(self.drag("drop", transfer))

        self.page.wait_for_timeout(500)
        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)
        expect(self.composer()).to_be_visible()
        self.assertEqual(self.page.url, support.APP_URL)

    def test_a_forward_sends_the_forwarded_files_and_a_file_of_your_own(self):
        subject = unique_subject()
        forward_subject = f"Fwd: {subject}"
        for sent_subject in (subject, forward_subject):
            self.addCleanup(support.destroy_emails_with_subject, sent_subject)
        support.import_email(email_with_an_attachment(subject))
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)
        self.page.locator(".mm-email .mm-forward").click()
        expect(self.names()).to_have_text(["agenda.txt"])

        self.attach([("notes.txt", "text/plain", NOTES)])

        expect(self.names()).to_have_text(["agenda.txt", "notes.txt"])
        self.composer().locator("[name=to]").fill(support.USER)
        self.send()
        sent, _ = support.wait_until_sent_and_delivered(forward_subject)
        attachments = attachments_of(sent["id"])
        self.assertEqual(names_and_types(attachments), [["agenda.txt", "text/plain"], ["notes.txt", "text/plain"]])
        self.assertEqual([support.download(part["blobId"]) for part in attachments], [b"Ferry at nine.", NOTES])
