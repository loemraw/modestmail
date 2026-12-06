"""The list pane showing the Inbox's threads."""

import json
import re

from playwright.sync_api import expect

import support

PAGE = 5


def assert_rows_line_up_with_the_pane(test, page):
    row = page.locator(".mm-row").first.bounding_box()
    pane = page.locator(".mm-list-pane")
    test.assertEqual(row["x"], pane.bounding_box()["x"])
    test.assertEqual(row["width"], pane.evaluate("e => e.clientWidth"))


class InboxTests(support.PageTestCase):
    def subjects(self):
        return self.page.locator(".mm-row-subject").all_inner_texts()

    def test_the_inbox_lists_its_threads_newest_first(self):
        support.open_inbox(self.page)

        self.assertEqual(self.subjects(), [row.subject for row in support.inbox_rows()])
        expect(self.page.locator(".mm-more")).to_have_count(0)

    def test_unread_threads_are_bold_and_read_threads_muted(self):
        support.open_inbox(self.page)

        text, muted = support.page_colour(self.page, "--text"), support.page_colour(self.page, "--muted")
        self.assertNotEqual(text, muted)
        items = self.page.locator(".mm-item")
        for index, row in enumerate(support.inbox_rows()):
            weight, colour = ("700", text) if row.unread else ("400", muted)
            for part in (".mm-row-from", ".mm-row-subject"):
                expect(items.nth(index).locator(part)).to_have_css("font-weight", weight)
                expect(items.nth(index).locator(part)).to_have_css("color", colour)
        unread = self.page.locator(".mm-item.is-unread .mm-row-subject").all_inner_texts()
        self.assertEqual(set(unread), {row.subject for row in support.inbox_rows() if row.unread})
        self.assertEqual(len(unread), len(set(unread)))

    def test_a_thread_with_several_emails_shows_how_many(self):
        support.open_inbox(self.page)

        items = self.page.locator(".mm-item")
        for index, row in enumerate(support.inbox_rows()):
            count = items.nth(index).locator(".mm-row-count")
            if row.count > 1:
                expect(count).to_have_text(str(row.count))
                item = items.nth(index)
                sender = item.locator(".mm-row-from").bounding_box()
                gap = count.bounding_box()["x"] - (sender["x"] + sender["width"])
                self.assertLessEqual(gap, 16)
                date = item.locator(".mm-row-date").bounding_box()
                link = item.locator(".mm-row")
                box = link.bounding_box()
                padding = float(link.evaluate("e => parseFloat(getComputedStyle(e).paddingRight)"))
                self.assertAlmostEqual(date["x"] + date["width"], box["x"] + box["width"] - padding, delta=1)
            else:
                expect(count).to_have_count(0)

    def test_rows_line_up_with_the_list_pane(self):
        support.open_inbox(self.page)

        assert_rows_line_up_with_the_pane(self, self.page)

    def test_each_row_shows_its_sender_date_and_preview(self):
        support.open_inbox(self.page)

        items = self.page.locator(".mm-item")
        self.assertEqual(items.count(), len(support.inbox_rows()))
        for index in range(items.count()):
            item = items.nth(index)
            expect(item.locator(".mm-row-from")).not_to_be_empty()
            expect(item.locator(".mm-row-date")).not_to_be_empty()
            expect(item.locator(".mm-row-date")).to_have_attribute("datetime", re.compile(r"\S"))
            expect(item.locator(".mm-row-preview")).not_to_be_empty()

    def small_pages(self, also=None):
        """Pages ten times smaller; the arguments of every Email/query are recorded in self.queries."""
        self.queries = []

        def change(name, arguments):
            if name == "Email/query":
                arguments["limit"] //= 10
                if also:
                    also(len(self.queries), arguments)
                self.queries.append(dict(arguments))

        support.change_jmap_requests(self.page, change)

    def test_show_more_loads_the_next_threads(self):
        support.turn_off_live_updates(self.page)
        self.small_pages()
        support.open_inbox(self.page)

        items = self.page.locator(".mm-item")
        expect(items).to_have_count(PAGE)
        more = self.page.locator(".mm-more")
        expect(more).to_have_text("Show more")
        more.focus()
        self.page.keyboard.press("Enter")
        expect(items).to_have_count(2 * PAGE)
        expect(more).to_be_visible()
        expect(more).not_to_have_attribute("aria-disabled", "true")
        self.assertTrue(more.evaluate("button => document.activeElement === button"))
        for shown in (3 * PAGE, 4 * PAGE):
            self.assertEqual(more.count(), 1)
            more.click()
            expect(items).to_have_count(shown)
        expect(more).to_have_count(0)
        self.assertEqual(self.subjects(), [row.subject for row in support.inbox_rows()])
        self.assertEqual([query["limit"] for query in self.queries], [5, 10, 15, 20])
        self.assertTrue(all(query["position"] == 0 for query in self.queries))

    def test_show_more_shows_the_inbox_as_it_is_now(self):
        expected = support.inbox_rows()
        archived = expected[1].subject

        def archive_elsewhere(number, arguments):
            if number >= 1:
                arguments["filter"] = {
                    "operator": "AND",
                    "conditions": [
                        arguments["filter"],
                        {"operator": "NOT", "conditions": [{"subject": archived}]},
                    ],
                }

        self.small_pages(archive_elsewhere)
        support.open_inbox(self.page)

        more = self.page.locator(".mm-more")
        for _ in range(10):
            if more.count() == 0:
                break
            more.click()
            self.page.wait_for_timeout(300)
        expect(more).to_have_count(0)
        subjects = self.subjects()
        self.assertEqual(subjects, [row.subject for row in expected if row.subject != archived])
        self.assertEqual(len(subjects), len(set(subjects)))

    def test_show_more_answers_one_click_at_a_time(self):
        support.turn_off_live_updates(self.page)
        self.small_pages()
        support.open_inbox(self.page)

        self.page.locator(".mm-more").dblclick()

        expect(self.page.locator(".mm-item")).to_have_count(2 * PAGE)
        self.page.wait_for_timeout(300)
        self.assertEqual(len(self.queries), 2)
        subjects = self.subjects()
        self.assertEqual(len(subjects), len(set(subjects)))

    def test_a_failed_show_more_shows_the_connection_screen(self):
        self.small_pages()
        posts = []

        def fail_the_show_more(route):
            posts.append(route.request)
            # The page's first two posts find the Inbox and load its first threads.
            if len(posts) <= 2:
                route.fallback()
            else:
                route.fulfill(
                    status=500,
                    content_type="application/problem+json",
                    body='{"type": "about:blank", "status": 500, "detail": "Server busy"}',
                )

        self.page.route(support.JMAP_API, fail_the_show_more)
        support.open_inbox(self.page)
        self.page.locator(".mm-more").click()

        expect(self.page.locator(".mm-screen h1")).to_have_text("Couldn't connect to the mail server")
        expect(self.page.locator(".mm-screen p")).to_contain_text("Server busy")

    def test_a_server_limit_caps_the_list(self):
        def limit_to_ten(route):
            response = route.fetch()
            session = response.json()
            session["capabilities"]["urn:ietf:params:jmap:core"]["maxObjectsInGet"] = 10
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", limit_to_ten)
        support.open_inbox(self.page)

        expected = [row.subject for row in support.inbox_rows()][:10]
        expect(self.page.locator(".mm-item")).to_have_count(10)
        self.assertEqual(self.subjects(), expected)
        expect(self.page.locator(".mm-more")).to_have_count(0)
        expect(self.page.locator(".mm-list-limit")).to_have_text("Showing the newest 10 threads.")

    def test_show_more_stops_at_the_server_limit(self):
        def limit_to_seventy(route):
            response = route.fetch()
            session = response.json()
            session["capabilities"]["urn:ietf:params:jmap:core"]["maxObjectsInGet"] = 70
            route.fulfill(response=response, body=json.dumps(session))

        asked_limits = []

        def small_pages(name, arguments):
            if name == "Email/query":
                asked_limits.append(arguments["limit"])
                arguments["limit"] //= 10

        support.turn_off_live_updates(self.page)
        self.page.route("**/.well-known/jmap", limit_to_seventy)
        support.change_jmap_requests(self.page, small_pages)
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-item")).to_have_count(PAGE)
        self.page.locator(".mm-more").click()

        expect(self.page.locator(".mm-item")).to_have_count(7)
        expect(self.page.locator(".mm-more")).to_have_count(0)
        expect(self.page.locator(".mm-list-limit")).to_have_text("Showing the newest 70 threads.")
        self.assertEqual(asked_limits, [50, 70])

    def test_an_inbox_emptied_before_show_more_says_so(self):
        def empty_from_the_second_query(number, arguments):
            if number >= 1:
                arguments["filter"] = {
                    "operator": "AND",
                    "conditions": [arguments["filter"], {"subject": "no seeded email has this subject"}],
                }

        support.turn_off_live_updates(self.page)
        self.small_pages(empty_from_the_second_query)
        support.open_inbox(self.page)
        self.page.locator(".mm-more").click()

        expect(self.page.locator(".mm-list-empty")).to_have_text("No mail in the Inbox.")
        expect(self.page.locator(".mm-item")).to_have_count(0)
        expect(self.page.locator(".mm-more")).to_have_count(0)

    def test_an_empty_inbox_says_so(self):
        def nothing_matches(name, arguments):
            if name == "Email/query":
                arguments["filter"] = {
                    "operator": "AND",
                    "conditions": [arguments["filter"], {"subject": "no seeded email has this subject"}],
                }

        support.change_jmap_requests(self.page, nothing_matches)
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-list-empty")).to_have_text("No mail in the Inbox.")
        expect(self.page.locator(".mm-item")).to_have_count(0)
        expect(self.page.locator(".mm-more")).to_have_count(0)

    def test_a_refused_request_for_the_inbox_shows_the_refused_screen(self):
        self.page.route(
            support.JMAP_API,
            lambda route: route.fulfill(status=401) if route.request.method == "POST" else route.fallback(),
        )
        self.page.goto(support.APP_URL)

        expect(self.page.locator(".mm-screen h1")).to_have_text("The mail server refused the request")

    def test_no_page_errors_while_listing_the_inbox(self):
        support.open_inbox(self.page)

        self.assertEqual(self.page_errors, [])


class NarrowInboxTests(support.PageTestCase):
    context_options = {"viewport": {"width": 700, "height": 800}}

    def test_rows_line_up_with_the_list_pane_on_a_narrow_screen(self):
        support.open_inbox(self.page)

        assert_rows_line_up_with_the_pane(self, self.page)


class NarrowHeaderTests(support.PageTestCase):
    context_options = {"viewport": {"width": 360, "height": 740}}

    def header_content(self):
        return self.page.locator(".mm-header").evaluate(
            """header => {
                const style = getComputedStyle(header);
                const box = header.getBoundingClientRect();
                const left = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
                const right = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
                return {left, right};
            }"""
        )

    def test_new_message_and_commands_share_the_header_on_one_line(self):
        support.open_inbox(self.page)

        compose = self.page.locator(".mm-compose").bounding_box()
        commands = self.page.locator(".mm-commands").bounding_box()
        content = self.header_content()
        self.assertAlmostEqual(compose["y"], commands["y"], delta=1)
        self.assertGreater(commands["x"], compose["x"] + compose["width"] - 1)
        self.assertAlmostEqual(compose["width"], commands["width"], delta=1)
        self.assertAlmostEqual(compose["x"], content["left"], delta=1)
        self.assertAlmostEqual(commands["x"] + commands["width"], content["right"], delta=1)
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 360)

    def test_new_message_and_commands_each_show_their_whole_label(self):
        support.open_inbox(self.page)

        for button in (".mm-compose", ".mm-commands"):
            fits = self.page.locator(button).evaluate("e => e.scrollWidth <= e.clientWidth")
            self.assertTrue(fits, button)

    def test_the_title_and_account_take_no_room_but_stay_readable_to_screen_readers(self):
        support.open_inbox(self.page)

        for part in (".mm-title", ".mm-account"):
            self.assertLessEqual(self.page.locator(part).bounding_box()["width"], 1, part)
        expect(self.page.get_by_role("heading", name="modestmail")).to_be_attached()
        expect(self.page.locator(".mm-account")).to_have_text(support.USER)

    def test_without_sending_commands_fills_the_header(self):
        def without_submission(route):
            response = route.fetch()
            session = response.json()
            del session["capabilities"][support.JMAP_SUBMISSION]
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", without_submission)
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-compose")).to_have_count(0)
        commands = self.page.locator(".mm-commands").bounding_box()
        content = self.header_content()
        self.assertAlmostEqual(commands["x"], content["left"], delta=1)
        self.assertAlmostEqual(commands["x"] + commands["width"], content["right"], delta=1)

    def test_the_back_link_is_finger_sized(self):
        lunch = "02-lunch-tomorrow.eml"
        self.restore_seed_seen_afterwards([lunch])
        support.open_inbox(self.page)
        support.open_thread(self.page, support.seed_subject(lunch))

        self.assertGreaterEqual(self.page.locator(".mm-back").bounding_box()["height"], 44)

    def test_the_back_link_shows_a_chevron_before_its_name_which_stays_inbox(self):
        lunch = "02-lunch-tomorrow.eml"
        self.restore_seed_seen_afterwards([lunch])
        support.open_inbox(self.page)
        support.open_thread(self.page, support.seed_subject(lunch))

        chevron = self.page.locator(".mm-back").evaluate(
            "e => { const style = getComputedStyle(e, '::before');"
            " return { content: style.content, width: parseFloat(style.width),"
            " border: style.borderLeftStyle }; }"
        )
        self.assertNotEqual(chevron["content"], "none")
        self.assertGreater(chevron["width"], 0)
        self.assertEqual(chevron["border"], "solid")
        expect(self.page.get_by_role("link", name="Inbox", exact=True)).to_be_visible()


class WideHeaderTests(support.PageTestCase):
    context_options = {"viewport": {"width": 1200, "height": 800}}

    def test_the_title_and_account_are_visible_at_their_usual_size(self):
        support.open_inbox(self.page)

        for part in (".mm-title", ".mm-account"):
            expect(self.page.locator(part)).to_be_visible()
            box = self.page.locator(part).bounding_box()
            self.assertGreater(box["width"], 40, part)
            self.assertGreater(box["height"], 10, part)
