"""Marking threads read and unread: opening a thread marks it read, and Mark unread marks it
unread again.

Every test gives the seed emails it marks back the $seen keyword dev/seed/index.json gives them,
and destroys any email it creates, so the other tests find the seed as it was.
"""

import json
import re
import time
import uuid

from playwright.sync_api import expect

import support

OFFSITE_AGENDA = ["04-offsite-agenda.eml", "05-offsite-agenda-reply.eml", "06-offsite-agenda-reply-2.eml"]
OFFSITE_AGENDA_ROW = support.seed_subject(OFFSITE_AGENDA[-1])
LUNCH = "02-lunch-tomorrow.eml"
TRAIL_MAP = "07-trail-map.eml"
WORKSHOP = "08-workshop-recap.eml"
UNREAD = re.compile(r"\bis-unread\b")
READING = re.compile(r"\bis-reading\b")
REFUSED = "The mail server refused the request"


def is_email_set(request):
    return "Email/set" in support.method_names(request)


def is_thread_fetch(request):
    return support.method_names(request)[:1] == ["Thread/get"]


def not_updated(request, description):
    """An answer to a request's Email/set that updates none of its emails, each for this reason."""
    _, arguments, call_id = json.loads(request.post_data)["methodCalls"][0]
    failures = {email_id: {"type": "forbidden", "description": description} for email_id in arguments["update"]}
    return json.dumps({
        "methodResponses": [["Email/set", {"accountId": arguments["accountId"], "notUpdated": failures}, call_id]],
        "sessionState": "0",
    })


def wait_until(page, condition, timeout=support.TIMEOUT):
    """Lets the page run until condition() is true, failing after timeout milliseconds."""
    deadline = time.monotonic() + timeout / 1000
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"Still not true after {timeout} ms")
        page.wait_for_timeout(50)


def mark_seed_emails_read(file_names):
    for file_name in file_names:
        support.set_seen(support.seed_email(file_name)["id"], True)


def seen_by_message_id(thread_id):
    """Whether each of the thread's emails on the server has $seen, by its Message-ID."""
    return {message["messageId"][0]: "$seen" in message["keywords"] for message in support.thread_emails(thread_id)}


def sent_reply(file_names):
    """JMAP Email properties for a reply from the test account, filed in Sent, to the last of
    these seed emails, which make up one thread."""
    references = [support.seed_message_id(file_name) for file_name in file_names]
    replied_to = support.seed_message(file_names[-1])["From"].addresses[0]
    return {
        "mailboxIds": {support.mailbox_ids()["sent"]: True},
        "keywords": {"$seen": True},
        "messageId": [f"marking-{uuid.uuid4()}@example.test"],
        "inReplyTo": [references[-1]],
        "references": references,
        "from": [{"name": "Alice", "email": support.USER}],
        "to": [{"name": replied_to.display_name, "email": replied_to.addr_spec}],
        "subject": support.seed_subject(file_names[-1]),
        "bodyValues": {"text": {"value": "See you there."}},
        "textBody": [{"partId": "text", "type": "text/plain"}],
    }


class MarkingTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors."""

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def row(self, file_name):
        return support.row_with_subject(self.page, support.seed_subject(file_name))

    def hold(self, is_held):
        """Holds back each JMAP request is_held(request) picks and lets the others through.

        Returns the list of held routes for the test to answer. Any still in it at the end are
        aborted.
        """
        held = []

        def hold_or_pass(route):
            if is_held(route.request):
                held.append(route)
            else:
                route.fallback()

        def abort_held():
            # A held request left unanswered reaches the server when the page closes, after the
            # seed's $seen is back.
            for route in held:
                route.abort()

        self.page.route(support.JMAP_API, hold_or_pass)
        self.addCleanup(abort_held)
        return held


class MarkingReadTests(MarkingTestCase):
    def test_opening_an_unread_thread_marks_each_of_its_emails_read(self):
        page = self.page
        self.restore_seed_seen_afterwards(OFFSITE_AGENDA)
        support.set_seen(support.seed_email(OFFSITE_AGENDA[0])["id"], False)
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        expect(item).to_have_class(UNREAD)

        with page.expect_response(lambda response: is_email_set(response.request)):
            support.open_thread(page, OFFSITE_AGENDA_ROW)

        expect(item).not_to_have_class(UNREAD)
        seen = seen_by_message_id(item.get_attribute("data-thread-id"))
        self.assertEqual(seen, {support.seed_message_id(file_name): True for file_name in OFFSITE_AGENDA})

    def test_opening_a_read_thread_sends_no_email_set(self):
        page = self.page
        names = []

        def record(route):
            names.extend(support.method_names(route.request))
            route.fallback()

        page.route(support.JMAP_API, record)
        support.open_inbox(page)
        expect(self.row(TRAIL_MAP)).not_to_have_class(UNREAD)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))
        # Time for a request marking the thread read, if the page were to send one.
        page.wait_for_timeout(500)

        self.assertIn("Thread/get", names)
        self.assertNotIn("Email/set", names)

    def test_a_failed_mark_read_names_the_reason_in_a_notice_and_shows_the_row_unread_again(self):
        page = self.page
        self.restore_seed_seen_afterwards([LUNCH])
        held = self.hold(is_email_set)
        support.open_inbox(page)
        item = self.row(LUNCH)
        expect(item).to_have_class(UNREAD)
        support.open_thread(page, support.seed_subject(LUNCH))
        wait_until(page, lambda: len(held) == 1)
        expect(item).not_to_have_class(UNREAD)

        route = held.pop()
        route.fulfill(status=200, content_type="application/json", body=not_updated(route.request, "The Inbox is read-only."))

        expect(page.locator(".mm-notice-text")).to_have_text("Couldn't mark this thread read: The Inbox is read-only.")
        expect(item).to_have_class(UNREAD)
        expect(page.locator(".mm-thread")).to_be_visible()

    def test_a_failed_mark_read_of_an_older_unread_email_leaves_the_row_not_bold(self):
        page = self.page
        self.restore_seed_seen_afterwards(OFFSITE_AGENDA)
        support.set_seen(support.seed_email(OFFSITE_AGENDA[-1])["id"], True)
        support.set_seen(support.seed_email(OFFSITE_AGENDA[0])["id"], False)

        def fail_email_set(route):
            if is_email_set(route.request):
                route.fulfill(status=200, content_type="application/json", body=not_updated(route.request, "The Inbox is read-only."))
            else:
                route.fallback()

        page.route(support.JMAP_API, fail_email_set)
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        expect(item).not_to_have_class(UNREAD)

        support.open_thread(page, OFFSITE_AGENDA_ROW)

        expect(page.locator(".mm-notice-text")).to_have_text("Couldn't mark this thread read: The Inbox is read-only.")
        expect(item).not_to_have_class(UNREAD)

    def test_a_thread_closed_before_it_shows_isnt_marked_read(self):
        page = self.page
        self.restore_seed_seen_afterwards([LUNCH])
        email_sets = []

        def record_email_set(request):
            if is_email_set(request):
                email_sets.append(request)

        page.on("request", record_email_set)
        support.open_inbox(page)
        held = self.hold(is_thread_fetch)
        item = self.row(LUNCH)
        item.locator(".mm-row").click()
        wait_until(page, lambda: len(held) == 1)
        page.evaluate("location.hash = ''")
        expect(page.locator(".mm-app")).not_to_have_class(READING)

        with page.expect_response(lambda response: is_thread_fetch(response.request)):
            held.pop().fallback()
        # Time for a request marking the thread read, if the page were to send one.
        page.wait_for_timeout(500)

        self.assertEqual(email_sets, [])
        expect(item).to_have_class(UNREAD)
        self.assertNotIn("$seen", support.seed_email(LUNCH)["keywords"])

    def test_a_refused_mark_read_shows_the_refused_screen(self):
        page = self.page
        self.restore_seed_seen_afterwards([LUNCH])
        page.route(
            support.JMAP_API,
            lambda route: route.fulfill(status=401) if is_email_set(route.request) else route.fallback(),
        )
        support.open_inbox(page)

        self.row(LUNCH).locator(".mm-row").click()

        expect(page.locator(".mm-screen h1")).to_have_text(REFUSED)


class MarkUnreadTests(MarkingTestCase):
    def test_mark_unread_marks_the_threads_newest_inbox_email_unread_and_goes_back_to_the_list(self):
        page = self.page
        self.restore_seed_seen_afterwards(OFFSITE_AGENDA)
        mark_seed_emails_read(OFFSITE_AGENDA)
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        expect(item).not_to_have_class(UNREAD)
        support.open_thread(page, OFFSITE_AGENDA_ROW)
        header = page.locator(".mm-thread-header > *").evaluate_all("parts => parts.map(part => part.className)")
        self.assertEqual(header, ["mm-thread-subject", "mm-thread-actions"])
        button = page.locator(".mm-thread-actions > .mm-mark-unread")
        expect(button).to_have_text("Mark unread")

        button.click()

        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(page.locator(".mm-app")).not_to_have_class(READING)
        self.assertEqual(page.evaluate("location.hash"), "")
        expect(item).to_have_class(UNREAD)
        expect(item.locator(".mm-row")).to_be_focused()
        seen = seen_by_message_id(item.get_attribute("data-thread-id"))
        expected = {support.seed_message_id(file_name): True for file_name in OFFSITE_AGENDA}
        expected[support.seed_message_id(OFFSITE_AGENDA[-1])] = False
        self.assertEqual(seen, expected)

    def test_mark_unread_marks_the_newest_inbox_email_when_the_threads_newest_is_in_sent(self):
        page = self.page
        self.restore_seed_seen_afterwards(OFFSITE_AGENDA)
        mark_seed_emails_read(OFFSITE_AGENDA)
        reply = sent_reply(OFFSITE_AGENDA)
        reply_id = support.create_email(reply)
        self.addCleanup(support.destroy_email, reply_id)
        thread_id = support.seed_email(OFFSITE_AGENDA[-1])["threadId"]
        self.assertEqual([message["id"] for message in support.thread_emails(thread_id)][-1], reply_id)
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        support.open_thread(page, OFFSITE_AGENDA_ROW)
        expect(page.locator(".mm-email")).to_have_count(len(OFFSITE_AGENDA) + 1)

        page.locator(".mm-mark-unread").click()

        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(item).to_have_class(UNREAD)
        seen = seen_by_message_id(thread_id)
        expected = {support.seed_message_id(file_name): True for file_name in OFFSITE_AGENDA}
        expected[support.seed_message_id(OFFSITE_AGENDA[-1])] = False
        expected[reply["messageId"][0]] = True
        self.assertEqual(seen, expected)

    def test_a_failed_mark_unread_names_the_reason_in_a_notice_and_keeps_the_thread_open(self):
        page = self.page
        self.restore_seed_seen_afterwards([TRAIL_MAP])
        failed = []

        def fail_the_first_email_set(route):
            if is_email_set(route.request) and not failed:
                failed.append(route.request)
                route.fulfill(status=200, content_type="application/json", body=not_updated(route.request, "The email is locked."))
            else:
                route.fallback()

        page.route(support.JMAP_API, fail_the_first_email_set)
        support.open_inbox(page)
        item = self.row(TRAIL_MAP)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))
        thread_hash = page.evaluate("location.hash")
        button = page.locator(".mm-mark-unread")

        button.click()

        expect(page.locator(".mm-notice-text")).to_have_text("Couldn't mark this thread unread: The email is locked.")
        expect(button).not_to_have_attribute("aria-disabled", "true")
        expect(page.locator(".mm-thread-subject")).to_have_text(support.seed_subject(TRAIL_MAP))
        expect(page.locator(".mm-app")).to_have_class(READING)
        self.assertEqual(page.evaluate("location.hash"), thread_hash)
        expect(item).not_to_have_class(UNREAD)

        button.click()

        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(item).to_have_class(UNREAD)
        self.assertEqual(len(failed), 1)

    def test_mark_unread_waits_until_the_threads_mark_read_is_answered(self):
        page = self.page
        self.restore_seed_seen_afterwards(OFFSITE_AGENDA)
        email_sets = []

        def the_first_email_set(request):
            if not is_email_set(request):
                return False
            email_sets.append(request)
            return len(email_sets) == 1

        held = self.hold(the_first_email_set)
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        support.open_thread(page, OFFSITE_AGENDA_ROW)
        wait_until(page, lambda: len(held) == 1)

        page.locator(".mm-mark-unread").click()
        # Time for Mark unread's request, if the page were to send it before the first is answered.
        page.wait_for_timeout(500)
        self.assertEqual(len(email_sets), 1)
        held.pop().fallback()

        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(item).to_have_class(UNREAD)
        self.assertNotIn("$seen", support.seed_email(OFFSITE_AGENDA[-1])["keywords"])

    def test_a_double_click_on_mark_unread_sends_one_request(self):
        page = self.page
        self.restore_seed_seen_afterwards([TRAIL_MAP])
        support.open_inbox(page)
        item = self.row(TRAIL_MAP)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))
        held = self.hold(is_email_set)

        page.locator(".mm-mark-unread").dblclick()
        # Time for a second request, if the page were to send one.
        page.wait_for_timeout(500)

        self.assertEqual(len(held), 1)
        held.pop().fallback()
        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(item).to_have_class(UNREAD)

    def test_a_mark_unread_answered_after_another_thread_opened_leaves_that_thread_open(self):
        page = self.page
        self.restore_seed_seen_afterwards([TRAIL_MAP])
        support.open_inbox(page)
        item = self.row(TRAIL_MAP)
        other = self.row(WORKSHOP)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))
        held = self.hold(is_email_set)
        page.locator(".mm-mark-unread").click()
        wait_until(page, lambda: len(held) == 1)
        support.open_thread(page, support.seed_subject(WORKSHOP))
        other_hash = page.evaluate("location.hash")
        expect(other.locator(".mm-row")).to_be_focused()

        held.pop().fallback()

        expect(item).to_have_class(UNREAD)
        self.assertEqual(page.evaluate("location.hash"), other_hash)
        expect(page.locator(".mm-thread-subject")).to_have_text(support.seed_subject(WORKSHOP))
        expect(page.locator(".mm-app")).to_have_class(READING)
        expect(other.locator(".mm-row")).to_be_focused()

    def test_a_refused_mark_unread_shows_the_refused_screen(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))
        page.route(
            support.JMAP_API,
            lambda route: route.fulfill(status=401) if is_email_set(route.request) else route.fallback(),
        )

        page.locator(".mm-mark-unread").click()

        expect(page.locator(".mm-screen h1")).to_have_text(REFUSED)


class NarrowMarkUnreadTests(MarkingTestCase):
    context_options = {"viewport": {"width": 390, "height": 800}}

    def test_mark_unread_on_a_narrow_screen_shows_the_list_with_the_threads_row_focused(self):
        page = self.page
        self.restore_seed_seen_afterwards([TRAIL_MAP])
        support.open_inbox(page)
        item = self.row(TRAIL_MAP)
        support.open_thread(page, support.seed_subject(TRAIL_MAP))

        page.locator(".mm-mark-unread").click()

        expect(page.locator(".mm-list-pane")).to_be_visible()
        expect(item).to_have_class(UNREAD)
        expect(item.locator(".mm-row")).to_be_focused()
