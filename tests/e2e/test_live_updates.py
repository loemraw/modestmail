"""Live updates: the list and the open thread follow changes made on the server, here directly over
JMAP, while the page is open."""

import datetime
import json
import re
import time
import urllib.parse
import uuid

from playwright.sync_api import expect

import support

UNREAD = re.compile(r"\bis-unread\b")
SELECTED = re.compile(r"\bis-selected\b")
REFUSED = "The mail server refused the request"
PAGE = 5
LONG_TEXT = "\n".join(f"Line {number} of the trip notes." for number in range(300))


def first_call(request):
    """The name and arguments of the first method call a request to the JMAP API posts, or
    (None, {}) for any other request."""
    if request.method != "POST" or not request.url.endswith("/jmap/"):
        return None, {}
    name, arguments, _ = json.loads(request.post_data)["methodCalls"][0]
    return name, arguments


def is_list_request(request):
    # The list's requests start with Email/query; a thread's start with Thread/get or Email/get.
    return first_call(request)[0] == "Email/query"


def unique_subject(words):
    return f"{words} {uuid.uuid4().hex[:8]}"


def unique_message_id():
    return f"{uuid.uuid4().hex}@example.test"


def hours_ago(hours):
    moment = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def wait_until(page, condition, timeout=support.TIMEOUT):
    """Lets the page run until condition() is true, failing after timeout milliseconds."""
    deadline = time.monotonic() + timeout / 1000
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"Still not true after {timeout} ms")
        page.wait_for_timeout(50)


def seed_attachment_part(file_name, name):
    """The body part of a seed email's attachment named name, as the server describes it."""
    client = support.mail_client()
    ids = [message["id"] for message in support.emails_with_subject(support.seed_subject(file_name))]
    emails = client.call("Email/get", {"accountId": client.account_id, "ids": ids, "properties": ["attachments"]})["list"]
    return next(part for message in emails for part in message["attachments"] if part["name"] == name)


def shown_email_ids(page):
    return page.locator(".mm-email").evaluate_all("(sections) => sections.map((section) => section.dataset.emailId)")


def is_email_set(request):
    return first_call(request)[0] == "Email/set"


def is_seen(email_id):
    """Whether the test account's email has the $seen keyword on the server."""
    return "$seen" in support.get_emails([email_id])[0]["keywords"]


def reverse_thread_order(route):
    """Routes the page's requests so that every Thread/get answers with the thread's emails in
    reverse order."""
    if first_call(route.request)[0] != "Thread/get":
        route.fallback()
        return
    response = route.fetch()
    answer = response.json()
    for name, arguments, _ in answer["methodResponses"]:
        if name == "Thread/get":
            for thread in arguments["list"]:
                thread["emailIds"].reverse()
    route.fulfill(response=response, body=json.dumps(answer))


class ListQueries:
    """Routes the page's list queries. Each asks for a tenth as many threads, so pages hold 5, and
    the test can hold the next one's answer or fail the next one. limits lists the limit each
    query sent."""

    def __init__(self, page):
        self.limits = []
        self.held = []
        self.next = "pass"
        page.route(support.JMAP_API, self.handle)

    def handle(self, route):
        if not is_list_request(route.request):
            route.fallback()
            return
        body = json.loads(route.request.post_data)
        body["methodCalls"][0][1]["limit"] //= 10
        self.limits.append(body["methodCalls"][0][1]["limit"])
        action, self.next = self.next, "pass"
        if action == "hold":
            # Fetched now, so the answer is the mail as it is before the test changes it.
            self.held.append((route, route.fetch(post_data=json.dumps(body))))
        elif action == "fail":
            route.fulfill(status=500, content_type="application/problem+json", body='{"status": 500, "detail": "Busy"}')
        else:
            route.fallback(post_data=json.dumps(body))

    def release(self):
        route, response = self.held.pop(0)
        route.fulfill(response=response)


class LiveUpdateTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors. self.list_answers holds the page's
    list requests that have had their answer."""

    def setUp(self):
        super().setUp()
        self.list_answers = []
        self.page.on("requestfinished", lambda request: self.list_answers.append(request) if is_list_request(request) else None)

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def open_inbox_hearing_changes(self):
        """Opens the Inbox and waits until the page hears of changes: its event stream has opened
        and the refresh that follows has had its answer. A change made after this reaches the page
        only through the event stream."""
        support.open_inbox(self.page)
        # The first answer is the Inbox's own; the second, the refresh after the event stream opened.
        wait_until(self.page, lambda: len(self.list_answers) >= 2)

    def create_inbox_email(self, subject, text, message_id=None, in_reply_to=None, received_at=None, attachments=None):
        """Creates an email in the Inbox that the test's cleanup destroys."""
        self.addCleanup(support.destroy_emails_with_subject, subject)
        return support.create_inbox_email(
            subject, text, message_id or unique_message_id(), in_reply_to, received_at, attachments
        )

    def hold_the_first(self, method):
        """Holds back the first request the page sends from now on whose first method call is
        method, and lets every other request through. Returns the list the held route goes in, for
        the test to answer, and the list of each such request the page sends."""
        held = []
        sent = []

        def hold_or_pass(route):
            if first_call(route.request)[0] == method:
                sent.append(route.request)
                if len(sent) == 1:
                    held.append(route)
                    return
            route.fallback()

        self.page.route(support.JMAP_API, hold_or_pass)
        return held, sent

    def mark_seed_email_seen(self):
        """Marks the newest unread seed email that is a thread of its own seen, until the test ends,
        and returns its subject."""
        subject = next(row.subject for row in support.inbox_rows() if row.unread and row.count == 1)
        [unread] = support.emails_with_subject(subject)
        self.addCleanup(support.set_keyword, unread["id"], "$seen", False)
        support.set_keyword(unread["id"], "$seen", True)
        return subject


class ListTests(LiveUpdateTestCase):
    def test_a_new_email_appears_at_the_top_of_the_list(self):
        page = self.page
        self.open_inbox_hearing_changes()
        subject = unique_subject("Bike ride on Sunday")

        self.create_inbox_email(subject, "Shall we ride to the lake?")

        expect(page.locator(".mm-item").first.locator(".mm-row-subject")).to_have_text(subject)
        expect(page.locator(".mm-item").first).to_have_class(UNREAD)
        expect(page.locator(".mm-item")).to_have_count(len(support.inbox_rows()) + 1)

    def test_marking_an_unread_email_seen_removes_its_rows_unread_mark(self):
        page = self.page
        self.open_inbox_hearing_changes()

        subject = self.mark_seed_email_seen()

        expect(support.row_with_subject(page, subject)).not_to_have_class(UNREAD)

    def test_a_row_of_a_thread_that_didnt_change_stays_the_same_element(self):
        page = self.page
        self.open_inbox_hearing_changes()
        changed = next(row.subject for row in support.inbox_rows() if row.unread and row.count == 1)
        other = next(row.subject for row in support.inbox_rows() if row.subject != changed)
        other_item = support.row_with_subject(page, other).element_handle()

        self.mark_seed_email_seen()

        expect(support.row_with_subject(page, changed)).not_to_have_class(UNREAD)
        self.assertTrue(other_item.evaluate("(item) => item.isConnected"))

    def test_a_click_held_down_on_a_row_while_another_thread_changes_opens_the_row(self):
        page = self.page
        self.open_inbox_hearing_changes()
        changed = next(row.subject for row in support.inbox_rows() if row.unread and row.count == 1)
        target = next(row.subject for row in support.inbox_rows() if row.subject != changed)
        target_item = support.row_with_subject(page, target)
        box = target_item.locator(".mm-row").bounding_box()
        page.mouse.move(box["x"] + 20, box["y"] + 10)
        page.mouse.down()

        self.mark_seed_email_seen()
        expect(support.row_with_subject(page, changed)).not_to_have_class(UNREAD)
        page.mouse.up()

        expect(target_item).to_have_class(SELECTED)
        expect(page.locator(".mm-thread")).to_be_attached()

    def test_a_refresh_keeps_the_lists_scroll_position_and_its_focused_row(self):
        page = self.page
        self.open_inbox_hearing_changes()
        # The focused row is the one that changes, so its item is replaced.
        changed = next(row.subject for row in support.inbox_rows() if row.unread and row.count == 1)
        focused_item = support.row_with_subject(page, changed)
        focused_thread_id = focused_item.get_attribute("data-thread-id")
        focused_item.locator(".mm-row").focus()
        pane = page.locator(".mm-list-pane")
        # Scrolled so that the focused row is out of sight: focusing it again mustn't bring it back.
        scroll_top = pane.evaluate("(pane) => { pane.scrollTop = pane.scrollHeight / 2; return pane.scrollTop; }")
        focused_box = focused_item.bounding_box()
        self.assertLess(focused_box["y"] + focused_box["height"], pane.bounding_box()["y"])

        self.mark_seed_email_seen()

        expect(focused_item).not_to_have_class(UNREAD)
        self.assertEqual(pane.evaluate("(pane) => pane.scrollTop"), scroll_top)
        self.assertEqual(
            page.evaluate("() => document.activeElement.matches('.mm-row') && document.activeElement.closest('.mm-item').dataset.threadId"),
            focused_thread_id,
        )

    def test_the_open_threads_row_stays_selected_when_a_refresh_changes_it(self):
        page = self.page
        subject = unique_subject("Plant swap")
        created = self.create_inbox_email(subject, "Bring a cutting or two.")
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        item = support.row_with_subject(page, subject)

        support.set_keyword(created["id"], "$seen", True)

        expect(item).not_to_have_class(UNREAD)
        expect(item).to_have_class(SELECTED)
        expect(item.locator(".mm-row")).to_have_attribute("aria-current", "true")
        expect(page.locator(".mm-item.is-selected")).to_have_count(1)

    def test_mail_arriving_in_an_empty_inbox_replaces_the_empty_message_with_the_list(self):
        page = self.page
        subject = unique_subject("Housewarming")

        def only_this_subject(name, arguments):
            if name == "Email/query":
                arguments["filter"] = {"operator": "AND", "conditions": [arguments["filter"], {"subject": subject}]}

        support.change_jmap_requests(page, only_this_subject)
        self.open_inbox_hearing_changes()
        expect(page.locator(".mm-list-empty")).to_have_text("No mail in the Inbox.")

        self.create_inbox_email(subject, "Come by on Saturday.")

        expect(page.locator(".mm-item .mm-row-subject")).to_have_text([subject])
        expect(page.locator(".mm-list-empty")).to_have_count(0)

    def test_show_more_appears_when_the_inbox_grows_past_the_threads_shown(self):
        page = self.page
        shown = len(support.inbox_rows())

        def ask_for_the_inbox_as_seeded(name, arguments):
            if name == "Email/query":
                arguments["limit"] = shown

        support.change_jmap_requests(page, ask_for_the_inbox_as_seeded)
        self.open_inbox_hearing_changes()
        expect(page.locator(".mm-more")).to_have_count(0)
        subject = unique_subject("Bike ride on Sunday")

        self.create_inbox_email(subject, "Shall we ride to the lake?")

        expect(page.locator(".mm-item").first.locator(".mm-row-subject")).to_have_text(subject)
        expect(page.locator(".mm-more")).to_be_visible()

    def test_a_show_more_answer_is_shown_when_a_refresh_after_it_fails(self):
        page = self.page
        queries = ListQueries(page)
        self.open_inbox_hearing_changes()
        items = page.locator(".mm-item")
        expect(items).to_have_count(PAGE)
        queries.next = "hold"
        page.locator(".mm-more").click()
        wait_until(page, lambda: queries.held)
        queries.next = "fail"
        answers = len(self.list_answers)

        self.mark_seed_email_seen()
        wait_until(page, lambda: len(self.list_answers) > answers)
        queries.release()

        expect(items).to_have_count(2 * PAGE)
        expect(page.locator(".mm-more")).not_to_have_attribute("aria-disabled", "true")
        page.locator(".mm-more").click()
        expect(items).to_have_count(3 * PAGE)
        self.assertEqual(queries.limits[-1], 3 * PAGE)

    def test_an_answer_older_than_the_one_shown_is_dropped(self):
        page = self.page
        queries = ListQueries(page)
        self.open_inbox_hearing_changes()
        queries.next = "hold"
        page.locator(".mm-more").click()
        wait_until(page, lambda: queries.held)
        answers = len(self.list_answers)

        # The refresh starts after Show more's fetch and is shown first; Show more's answer, from
        # before the change, comes last.
        subject = self.mark_seed_email_seen()
        expect(support.row_with_subject(page, subject)).not_to_have_class(UNREAD)
        expect(page.locator(".mm-item")).to_have_count(2 * PAGE)
        queries.release()
        wait_until(page, lambda: len(self.list_answers) >= answers + 2)
        # Time for the page to handle the late answer, which changes nothing that can be waited for.
        page.wait_for_timeout(500)

        self.assertNotRegex(support.row_with_subject(page, subject).get_attribute("class"), UNREAD)

    def test_a_refused_refresh_shows_the_refused_screen(self):
        page = self.page
        self.open_inbox_hearing_changes()
        page.route(support.JMAP_API, lambda route: route.fulfill(status=401) if route.request.method == "POST" else route.fallback())

        self.mark_seed_email_seen()

        expect(page.locator(".mm-screen h1")).to_have_text(REFUSED)


class EventStreamTests(LiveUpdateTestCase):
    def test_the_event_stream_is_the_sessions_template_for_email_changes_with_pings_every_30_seconds(self):
        page = self.page
        stream_urls = []
        page.on("request", lambda request: stream_urls.append(request.url) if request.resource_type == "eventsource" else None)
        self.open_inbox_hearing_changes()
        session_url = support.APP_URL + ".well-known/jmap"
        template = page.request.get(session_url).json()["eventSourceUrl"]
        filled = template.replace("{types}", "Email").replace("{closeafter}", "no").replace("{ping}", "30")

        self.assertIn("types=Email&closeafter=no&ping=30", filled)
        self.assertEqual(stream_urls, [urllib.parse.urljoin(session_url, filled)])

    def test_the_page_connects_again_when_its_event_stream_first_fails(self):
        page = self.page
        attempts = []

        def fail_the_first_attempt(route):
            if route.request.resource_type != "eventsource":
                route.fallback()
                return
            attempts.append(route.request.url)
            if len(attempts) == 1:
                route.fulfill(status=503, body="")
            else:
                route.fallback()

        page.route("**/*", fail_the_first_attempt)
        self.open_inbox_hearing_changes()
        self.assertEqual(len(attempts), 2)
        subject = unique_subject("Tickets for Friday")

        self.create_inbox_email(subject, "I got two tickets.")

        expect(page.locator(".mm-item").first.locator(".mm-row-subject")).to_have_text(subject)

    def test_a_screen_that_stops_the_page_closes_its_event_stream(self):
        page = self.page
        closed = []
        page.on("requestfailed", lambda request: closed.append(request) if request.resource_type == "eventsource" else None)
        self.open_inbox_hearing_changes()
        page.route(
            support.JMAP_API,
            lambda route: route.fulfill(status=401) if first_call(route.request)[0] == "Thread/get" else route.fallback(),
        )

        page.locator(".mm-row").first.click()

        expect(page.locator(".mm-screen h1")).to_have_text(REFUSED)
        wait_until(page, lambda: closed)


class OpenThreadTests(LiveUpdateTestCase):
    def test_a_reply_joins_the_open_thread_without_reloading_the_email_shown(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        page.evaluate("(selector) => { document.querySelector(selector).contentWindow.keptByTheTest = true; }", support.FRAMES)

        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)

        self.assertEqual(reply["threadId"], original["threadId"])
        expect(page.locator(".mm-email")).to_have_count(2)
        self.assertEqual(shown_email_ids(page), [original["id"], reply["id"]])
        support.wait_for_email_frames(page)
        self.assertIn("Yes, see you at the pier.", support.in_email_frame(page, "(doc) => doc.body.textContent", index=1))
        self.assertTrue(page.evaluate("(selector) => document.querySelector(selector).contentWindow.keptByTheTest === true", support.FRAMES))

    def test_a_reply_with_an_attachment_gets_the_link_opening_the_thread_would_give_it(self):
        page = self.page
        subject = unique_subject("Workshop notes")
        original_message_id = unique_message_id()
        self.create_inbox_email(subject, "Could you send the notes?", message_id=original_message_id)
        notes = seed_attachment_part("08-workshop-recap.eml", "notes.txt")
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)

        self.create_inbox_email(
            "Re: " + subject,
            "Here they are.",
            in_reply_to=original_message_id,
            attachments=[{"blobId": notes["blobId"], "type": "text/plain", "name": "notes.txt"}],
        )

        inserted = page.locator(".mm-email").nth(1).locator(".mm-attachment-link")
        expect(inserted).to_have_count(1)
        inserted_link = {"href": inserted.get_attribute("href"), "download": inserted.get_attribute("download")}
        support.open_inbox(page)
        support.open_thread(page, "Re: " + subject)
        opened =page.locator(".mm-email").nth(1).locator(".mm-attachment-link")
        expect(opened).to_have_count(1)
        self.assertEqual(inserted_link, {"href": opened.get_attribute("href"), "download": opened.get_attribute("download")})
        self.assertEqual(inserted_link["download"], "notes.txt")

    def test_a_reply_that_arrived_between_two_shown_emails_goes_between_them(self):
        page = self.page
        subject = unique_subject("Ferry times")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=first_message_id, received_at=hours_ago(3))
        last = self.create_inbox_email("Re: " + subject, "See you there.", in_reply_to=first_message_id, received_at=hours_ago(1))
        self.open_inbox_hearing_changes()
        support.open_thread(page, "Re: " + subject)
        last_frame = page.locator(support.FRAMES).nth(1).element_handle()

        middle = self.create_inbox_email("Re: " + subject, "Or the 10:20?", in_reply_to=first_message_id, received_at=hours_ago(2))

        self.assertEqual(middle["threadId"], first["threadId"])
        expect(page.locator(".mm-email")).to_have_count(3)
        self.assertEqual(shown_email_ids(page), [first["id"], middle["id"], last["id"]])
        self.assertTrue(last_frame.evaluate("(frame) => frame.isConnected"))

    def test_destroying_an_email_of_the_open_thread_removes_only_its_section(self):
        page = self.page
        subject = unique_subject("Trip notes")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, LONG_TEXT, message_id=first_message_id, received_at=hours_ago(3))
        middle = self.create_inbox_email("Re: " + subject, LONG_TEXT, in_reply_to=first_message_id, received_at=hours_ago(2))
        last = self.create_inbox_email("Re: " + subject, "The last word.", in_reply_to=first_message_id, received_at=hours_ago(1))
        self.open_inbox_hearing_changes()
        support.open_thread(page, "Re: " + subject)
        frames = page.locator(support.FRAMES)
        first_frame, last_frame = frames.nth(0).element_handle(), frames.nth(2).element_handle()
        reader = page.locator(".mm-reader")
        scroll_top = reader.evaluate("(reader) => { reader.scrollTop = 1500; return reader.scrollTop; }")
        self.assertEqual(scroll_top, 1500)

        client = support.mail_client()
        client.call("Email/set", {"accountId": client.account_id, "destroy": [middle["id"]]})

        expect(page.locator(".mm-email")).to_have_count(2)
        self.assertEqual(shown_email_ids(page), [first["id"], last["id"]])
        self.assertEqual(reader.evaluate("(reader) => reader.scrollTop"), scroll_top)
        self.assertTrue(first_frame.evaluate("(frame) => frame.isConnected"))
        self.assertTrue(last_frame.evaluate("(frame) => frame.isConnected"))

    def test_destroying_the_open_threads_first_email_shows_the_next_ones_subject(self):
        page = self.page
        subject = unique_subject("Ferry times")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=first_message_id, received_at=hours_ago(2))
        second = self.create_inbox_email("Re: " + subject, "See you there.", in_reply_to=first_message_id, received_at=hours_ago(1))
        self.open_inbox_hearing_changes()
        support.open_thread(page, "Re: " + subject)
        expect(page.locator(".mm-thread-subject")).to_have_text(subject)

        client = support.mail_client()
        client.call("Email/set", {"accountId": client.account_id, "destroy": [first["id"]]})

        expect(page.locator(".mm-email")).to_have_count(1)
        self.assertEqual(shown_email_ids(page), [second["id"]])
        expect(page.locator(".mm-thread-subject")).to_have_text("Re: " + subject)

    def test_a_thread_whose_emails_come_back_in_another_order_is_shown_again_in_that_order_and_marked_read(self):
        page = self.page
        subject = unique_subject("Ferry times")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=first_message_id, received_at=hours_ago(2))
        second = self.create_inbox_email("Re: " + subject, "See you there.", in_reply_to=first_message_id, received_at=hours_ago(1))
        # Read already, so opening the thread changes nothing: the change below is the only one.
        support.set_keyword(first["id"], "$seen", True)
        support.set_keyword(second["id"], "$seen", True)
        self.open_inbox_hearing_changes()
        support.open_thread(page, "Re: " + subject)
        self.assertEqual(shown_email_ids(page), [first["id"], second["id"]])

        page.route(support.JMAP_API, reverse_thread_order)
        support.set_keyword(first["id"], "$seen", False)

        expect(page.locator(".mm-email")).to_have_count(2)
        wait_until(page, lambda: shown_email_ids(page) == [second["id"], first["id"]])
        wait_until(page, lambda: is_seen(first["id"]))

    def test_a_reply_that_arrives_while_the_thread_loads_appears_once_it_shows(self):
        page = self.page
        subject = unique_subject("Picnic plans")
        first_message_id = unique_message_id()
        self.create_inbox_email(subject, "Saturday at noon?", message_id=first_message_id)
        self.open_inbox_hearing_changes()
        held = []

        def hold_the_thread(route):
            calls = json.loads(route.request.post_data)["methodCalls"] if first_call(route.request)[0] else []
            if not held and calls and calls[0][0] == "Thread/get" and len(calls) == 2:
                # Fetched now, so the answer is the thread as it is before the reply.
                held.append((route, route.fetch()))
                return
            route.fallback()

        page.route(support.JMAP_API, hold_the_thread)
        support.row_with_subject(page, subject).locator(".mm-row").click()
        wait_until(page, lambda: held)
        expect(page.locator(".mm-reader-note")).to_have_text("Loading…")

        self.create_inbox_email("Re: " + subject, "Noon works.", in_reply_to=first_message_id)
        # Once the list shows the reply, the refresh has been to the thread, which was still loading.
        expect(support.row_with_subject(page, "Re: " + subject).locator(".mm-row-count")).to_have_text("2")
        route, response = held[0]
        route.fulfill(response=response)

        expect(page.locator(".mm-email")).to_have_count(2)

    def test_destroying_the_open_threads_only_email_says_the_thread_no_longer_exists(self):
        page = self.page
        subject = unique_subject("Garden plot keys")
        self.create_inbox_email(subject, "The keys are under the mat.")
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)

        support.destroy_emails_with_subject(subject)

        expect(page.locator(".mm-reader-note")).to_have_text("This thread no longer exists.")
        expect(page.locator(".mm-thread")).to_have_count(0)
        expect(support.row_with_subject(page, subject)).to_have_count(0)

    def test_an_email_that_arrives_in_the_open_thread_is_marked_read(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)

        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)

        expect(page.locator(".mm-email")).to_have_count(2)
        wait_until(page, lambda: is_seen(reply["id"]))
        expect(support.row_with_subject(page, "Re: " + subject)).not_to_have_class(UNREAD)

    def test_mark_unread_after_a_reply_arrives_marks_only_the_reply_unread(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)
        expect(page.locator(".mm-email")).to_have_count(2)

        page.locator(".mm-mark-unread").click()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertFalse(is_seen(reply["id"]))
        self.assertTrue(is_seen(original["id"]))

    def test_mark_unread_waits_until_the_mark_read_of_an_email_that_arrived_is_answered(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        with page.expect_response(lambda response: is_email_set(response.request)):
            support.open_thread(page, subject)
        held, email_sets = self.hold_the_first("Email/set")
        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)
        wait_until(page, lambda: held)
        self.assertEqual(list(first_call(held[0].request)[1]["update"]), [reply["id"]])

        page.locator(".mm-mark-unread").click()
        # Time for Mark unread's request, if the page were to send it before the held one is answered.
        page.wait_for_timeout(500)
        self.assertEqual(len(email_sets), 1)
        held.pop().fallback()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertEqual(len(email_sets), 2)
        self.assertFalse(is_seen(reply["id"]))

    def test_mark_unread_waits_until_the_mark_read_of_a_rebuilt_thread_is_answered(self):
        page = self.page
        subject = unique_subject("Ferry times")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=first_message_id, received_at=hours_ago(2))
        second = self.create_inbox_email("Re: " + subject, "See you there.", in_reply_to=first_message_id, received_at=hours_ago(1))
        # Read already, so opening the thread changes nothing: the change below is the only one.
        support.set_keyword(first["id"], "$seen", True)
        support.set_keyword(second["id"], "$seen", True)
        self.open_inbox_hearing_changes()
        support.open_thread(page, "Re: " + subject)
        held, email_sets = self.hold_the_first("Email/set")
        page.route(support.JMAP_API, reverse_thread_order)
        support.set_keyword(first["id"], "$seen", False)
        wait_until(page, lambda: held)
        self.assertEqual(shown_email_ids(page), [second["id"], first["id"]])
        self.assertEqual(first_call(held[0].request)[1]["update"], {first["id"]: {"keywords/$seen": True}})

        page.locator(".mm-mark-unread").click()
        # Time for Mark unread's request, if the page were to send it before the held one is answered.
        page.wait_for_timeout(500)
        self.assertEqual(len(email_sets), 1)
        held.pop().fallback()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertEqual(len(email_sets), 2)
        self.assertFalse(is_seen(first["id"]))

    def test_a_reply_fetched_while_mark_unread_works_isnt_shown_or_marked_read(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        # Read already, so opening the thread sends no Email/set: Mark unread's is the first.
        support.set_keyword(original["id"], "$seen", True)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        held_fetches, _ = self.hold_the_first("Email/get")
        held_sets, email_sets = self.hold_the_first("Email/set")
        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)
        wait_until(page, lambda: held_fetches)
        self.assertEqual(first_call(held_fetches[0].request)[1]["ids"], [reply["id"]])
        expect(support.row_with_subject(page, "Re: " + subject)).to_have_class(UNREAD)

        page.locator(".mm-mark-unread").click()
        wait_until(page, lambda: held_sets)
        held_fetches.pop().fallback()
        # Time for the reply to be shown and marked read, if the page were to do either.
        page.wait_for_timeout(500)
        self.assertEqual(shown_email_ids(page), [original["id"]])
        held_sets.pop().fallback()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertEqual([list(first_call(request)[1]["update"]) for request in email_sets], [[original["id"]]])
        self.assertFalse(is_seen(original["id"]))
        self.assertFalse(is_seen(reply["id"]))

    def test_a_thread_whose_order_changes_while_mark_unread_waits_isnt_rebuilt(self):
        page = self.page
        subject = unique_subject("Ferry times")
        first_message_id = unique_message_id()
        first = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=first_message_id, received_at=hours_ago(2))
        second = self.create_inbox_email("Re: " + subject, "See you there.", in_reply_to=first_message_id, received_at=hours_ago(1))
        self.open_inbox_hearing_changes()
        held, _ = self.hold_the_first("Email/set")
        support.open_thread(page, "Re: " + subject)
        wait_until(page, lambda: held)
        button = page.locator(".mm-mark-unread")
        button.click()
        page.route(support.JMAP_API, reverse_thread_order)
        answers = len(self.list_answers)

        support.set_keyword(first["id"], "$flagged", True)
        wait_until(page, lambda: len(self.list_answers) > answers)
        # Time for the thread to be shown again in the new order, if the page were to do it.
        page.wait_for_timeout(500)
        self.assertEqual(shown_email_ids(page), [first["id"], second["id"]])
        self.assertEqual(button.get_attribute("aria-disabled"), "true")
        held.pop().fallback()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertFalse(is_seen(second["id"]))

    def test_mark_unread_after_a_newer_email_joins_outside_the_inbox_marks_the_newest_inbox_email_unread(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        sent_id = support.create_email({
            "mailboxIds": {support.mailbox_ids()["sent"]: True},
            "keywords": {"$seen": True},
            "messageId": [unique_message_id()],
            "inReplyTo": [original_message_id],
            "references": [original_message_id],
            "from": [{"name": "Alice", "email": support.USER}],
            "to": [{"name": "Casey Test", "email": "casey@example.test"}],
            "subject": "Re: " + subject,
            "bodyValues": {"text": {"value": "Yes, see you at the pier."}},
            "textBody": [{"partId": "text", "type": "text/plain"}],
        })
        self.addCleanup(support.destroy_email, sent_id)
        expect(page.locator(".mm-email")).to_have_count(2)
        self.assertEqual(shown_email_ids(page), [original["id"], sent_id])

        page.locator(".mm-mark-unread").click()

        expect(page.locator(".mm-thread")).to_have_count(0)
        self.assertFalse(is_seen(original["id"]))
        self.assertTrue(is_seen(sent_id))

    def test_a_failed_mark_read_of_an_arrived_email_names_the_reason_and_leaves_the_row_alone(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        # Read already, so opening the thread sends no Email/set: the reply's mark-read is the first.
        support.set_keyword(original["id"], "$seen", True)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        held, _ = self.hold_the_first("Email/set")
        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)
        wait_until(page, lambda: held)
        self.assertEqual(list(first_call(held[0].request)[1]["update"]), [reply["id"]])
        item = support.row_with_subject(page, "Re: " + subject)
        self.assertRegex(item.get_attribute("class"), UNREAD)

        held.pop().fulfill(status=500, content_type="application/problem+json", body='{"status": 500, "detail": "Busy"}')

        expect(page.locator(".mm-notice-text")).to_have_text(re.compile(r"^Couldn't mark this thread read: .* answered HTTP 500: Busy$"))
        self.assertRegex(item.get_attribute("class"), UNREAD)

    def test_a_reply_that_arrives_while_mark_unread_works_is_shown_and_marked_read_once_mark_unread_fails(self):
        page = self.page
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        # Read already, so opening the thread sends no Email/set: Mark unread's is the first.
        support.set_keyword(original["id"], "$seen", True)
        self.open_inbox_hearing_changes()
        support.open_thread(page, subject)
        held_mark_unread, _ = self.hold_the_first("Email/set")
        button = page.locator(".mm-mark-unread")
        button.click()
        wait_until(page, lambda: held_mark_unread)
        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)
        item = support.row_with_subject(page, "Re: " + subject)
        expect(item).to_have_class(UNREAD)
        # Time for the reply to be shown, if the page were to show it while Mark unread works.
        page.wait_for_timeout(500)
        self.assertEqual(shown_email_ids(page), [original["id"]])
        held_mark_read, _ = self.hold_the_first("Email/set")

        held_mark_unread.pop().fulfill(status=500, content_type="application/problem+json", body='{"status": 500, "detail": "Busy"}')

        expect(page.locator(".mm-notice-text")).to_have_text(re.compile(r"^Couldn't mark this thread unread: .* answered HTTP 500: Busy$"))
        expect(button).not_to_have_attribute("aria-disabled", "true")
        wait_until(page, lambda: shown_email_ids(page) == [original["id"], reply["id"]])
        wait_until(page, lambda: held_mark_read)
        self.assertEqual(list(first_call(held_mark_read[0].request)[1]["update"]), [reply["id"]])
        self.assertRegex(item.get_attribute("class"), UNREAD)
        held_mark_read.pop().fallback()
        wait_until(page, lambda: is_seen(reply["id"]))

    def test_a_reply_joins_a_thread_opened_after_mark_unread_closed_another(self):
        page = self.page
        marked_subject = unique_subject("Plant swap")
        self.create_inbox_email(marked_subject, "Bring a cutting or two.")
        subject = unique_subject("Ferry times")
        original_message_id = unique_message_id()
        original = self.create_inbox_email(subject, "Shall we take the 9:40 ferry?", message_id=original_message_id)
        self.open_inbox_hearing_changes()
        support.open_thread(page, marked_subject)
        page.locator(".mm-mark-unread").click()
        expect(page.locator(".mm-thread")).to_have_count(0)
        support.open_thread(page, subject)

        reply = self.create_inbox_email("Re: " + subject, "Yes, see you at the pier.", in_reply_to=original_message_id)

        expect(page.locator(".mm-email")).to_have_count(2)
        self.assertEqual(shown_email_ids(page), [original["id"], reply["id"]])
