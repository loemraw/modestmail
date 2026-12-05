"""The reader: opening a thread from the list or from the page's address, and showing its emails."""

import base64
import json
import re
import time
import urllib.parse

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import expect

import support

OFFSITE_AGENDA = ["04-offsite-agenda.eml", "05-offsite-agenda-reply.eml", "06-offsite-agenda-reply-2.eml"]
OFFSITE_AGENDA_ROW = support.seed_subject(OFFSITE_AGENDA[-1])
NEWSLETTER = support.seed_subject("03-newsletter.eml")
SHARED_PHOTOS = support.seed_subject("30-shared-photos.eml")
LUNCH = support.seed_subject("02-lunch-tomorrow.eml")
TRAIL_MAP = support.seed_subject("07-trail-map.eml")
ROOM_BOOKING = support.seed_subject("29-room-booking.eml")
# The emails the seed leaves unread in the threads these tests open. Opening a thread marks them read.
UNREAD_SEED_EMAILS = ["02-lunch-tomorrow.eml", "03-newsletter.eml", OFFSITE_AGENDA[-1]]

NEWSLETTER_IMAGES = re.findall(
    r'<img[^>]*\ssrc="(https://[^"]+)"',
    support.seed_message("03-newsletter.eml").get_body(preferencelist=("html",)).get_content(),
)
TRAIL_MAP_TEXT = support.seed_message("07-trail-map.eml").get_body(preferencelist=("plain",)).get_content()
TRAIL_MAP_LINK = re.search(r"https://\S+", TRAIL_MAP_TEXT).group(0)
# Protocol-relative, so on the scheme of the frame's base address.
SHARED_PHOTOS_PIXEL = "https://example.com/pixel.gif"

SANDBOX = ["allow-popups", "allow-popups-to-escape-sandbox", "allow-same-origin"]
APP_HOST = urllib.parse.urlsplit(support.APP_URL).netloc
WHITE = "rgb(255, 255, 255)"
TRANSPARENT = "rgba(0, 0, 0, 0)"
DARK_SUPPORT_META = '<meta name="color-scheme" content="light dark">'
DARK_SUPPORT_STYLE = "<style>@media (prefers-color-scheme: dark) { p { color: rgb(1, 2, 3); } }</style>"
ONE_PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
TRACKER = "https://tracker.example.com"
# Each way an email might load something from the web without Load remote content, and the parts of the
# frame's hook that keep the rest back until it.
TRACKING_EMAIL = f"""<!DOCTYPE html>
<html>
<head>
<style>
  @import url("{TRACKER}/import.css");
  @font-face {{ font-family: "Tracked"; src: url("{TRACKER}/font.woff2"); }}
  .styled {{ font-family: "Tracked"; background-image: url("{TRACKER}/style-element.png"); }}
</style>
<link rel="stylesheet" href="{TRACKER}/link.css">
</head>
<body>
<p class="styled">Styled by the style element</p>
<p style="background-image: url('{TRACKER}/style-attribute.png')">Styled by its own attribute</p>
<video poster="{TRACKER}/poster.png" width="20" height="20"></video>
<svg width="20" height="20"><image href="{TRACKER}/svg-image.png" width="20" height="20"/></svg>
<input type="image" src="{TRACKER}/input.png" alt="Input">
<picture><source srcset="{TRACKER}/source.png"><img alt="Picture"></picture>
<table background="{TRACKER}/table.png"><tr><td>Table</td></tr></table>
<img data-mm-remote-src="/x" alt="Spoof">
<img src="/relative.png" alt="Relative">
<p style="background: url(/probe-relative.png)">Relative background</p>
</body>
</html>"""
MOVED_ASIDE = {
    "svg image": ("href", f"{TRACKER}/svg-image.png"),
    "table": ("background", f"{TRACKER}/table.png"),
    "video": ("poster", f"{TRACKER}/poster.png"),
    "input": ("src", f"{TRACKER}/input.png"),
    "source": ("srcset", f"{TRACKER}/source.png"),
}
BANNER = f"{TRACKER}/banner.png"
BODY_BACKGROUND = f"{TRACKER}/body-background.png"
# Records, for each change to an email frame (added to the page, or its style changed), whether
# it is hidden and whether its email is in it.
FRAME_VISIBILITY_LOG = """
window.frameVisibility = [];
new MutationObserver((records) => {
    for (const record of records) {
        const nodes = record.type === "attributes" ? [record.target] : [...record.addedNodes];
        const frames = nodes.flatMap((node) => node.nodeType !== Node.ELEMENT_NODE ? [] : [
            ...(node.matches("iframe.mm-email-body") ? [node] : []),
            ...node.querySelectorAll("iframe.mm-email-body"),
        ]);
        for (const frame of frames) {
            window.frameVisibility.push({
                change: record.type,
                hidden: frame.style.visibility === "hidden",
                shown: (frame.contentDocument?.body?.childElementCount ?? 0) > 0,
            });
        }
    }
}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
"""


def first_line(file_name):
    return support.seed_message(file_name).get_body(preferencelist=("plain",)).get_content().strip().splitlines()[0]


def thread_hash(thread_id):
    # The same characters encodeURIComponent leaves as they are.
    return "#thread=" + urllib.parse.quote(thread_id, safe="!'()*")


def answer_with_one_pixel(requested):
    def answer(route):
        requested.append(route.request.url)
        route.fulfill(status=200, content_type="image/png", body=ONE_PIXEL_PNG)

    return answer


def record_web_requests(page):
    """Answers every request that isn't to the page's own server, and every request to it for a
    path starting /probe-, with a 1×1 PNG. Returns the list of their addresses, which grows as
    they come."""
    hits = []

    def answer(route):
        address = urllib.parse.urlsplit(route.request.url)
        if address.netloc == APP_HOST and not address.path.startswith("/probe-"):
            route.fallback()
            return
        hits.append(route.request.url)
        route.fulfill(status=200, content_type="image/png", body=ONE_PIXEL_PNG)

    page.route("**/*", answer)
    return hits


def wait_until(page, condition, timeout=support.TIMEOUT):
    """Lets the page run until condition() is true, failing after timeout milliseconds."""
    deadline = time.monotonic() + timeout / 1000
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"Still not true after {timeout} ms")
        page.wait_for_timeout(50)


def first_call(request):
    """The name and arguments of the first method call a request to the JMAP API posts, or
    (None, {}) for a request that posts none."""
    if request.method != "POST":
        return None, {}
    name, arguments, _ = json.loads(request.post_data)["methodCalls"][0]
    return name, arguments


def is_request_for_a_thread(request):
    # The Inbox's requests call Thread/get too, after Email/query; a thread's request starts with it.
    return first_call(request)[0] == "Thread/get"


def is_request_for_thread(request, thread_id):
    name, arguments = first_call(request)
    return name == "Thread/get" and arguments.get("ids") == [thread_id]


def hold_requests_for_thread(page, thread_id):
    """Holds the page's requests for a thread until the test lets each go, with continue_().
    Returns the list of held routes, which grows as they come."""
    held = []

    def hold(route):
        if is_request_for_thread(route.request, thread_id):
            held.append(route)
        else:
            route.fallback()

    page.route(support.JMAP_API, hold)
    return held


def change_thread_emails(page, change):
    """Calls change(email) on every email in the server's answers to the page's requests for a
    thread; the page gets the changed emails."""

    def edit(route):
        if not is_request_for_a_thread(route.request):
            route.fallback()
            return
        response = route.fetch()
        answer = response.json()
        for name, arguments, _ in answer["methodResponses"]:
            if name == "Email/get":
                for found in arguments["list"]:
                    change(found)
        route.fulfill(response=response, body=json.dumps(answer))

    page.route(support.JMAP_API, edit)


def change_html(edit):
    """A change for change_thread_emails: each HTML part's text becomes edit(text)."""

    def change(found):
        for part in found["htmlBody"]:
            if part["type"] == "text/html":
                body_value = found["bodyValues"][part["partId"]]
                body_value["value"] = edit(body_value["value"])

    return change


def prepend_to_html(prefix):
    return change_html(lambda value: prefix + value)


def replace_html(html):
    return change_html(lambda value: html)


def open_room_booking_as(page, html):
    """Opens the room booking's thread with html in place of its email's HTML."""
    change_thread_emails(page, replace_html(html))
    support.open_inbox(page)
    support.open_thread(page, ROOM_BOOKING)


def frame_colours(page):
    """The first email frame's colour scheme, the background it shows (its body's, or else its
    root's), its body's text colour, and its first paragraph's colour."""
    return support.in_email_frame(
        page,
        """(doc, transparent) => {
            const style = (element) => doc.defaultView.getComputedStyle(element);
            const paragraph = doc.querySelector("p");
            return {
                scheme: style(doc.documentElement).colorScheme,
                background: [doc.body, doc.documentElement]
                    .map((element) => style(element).backgroundColor)
                    .find((colour) => colour !== transparent),
                text: style(doc.body).color,
                paragraph: paragraph && style(paragraph).color,
            };
        }""",
        TRANSPARENT,
    )


def wait_for_loaded_images(page, sources):
    """Waits until the frame shows an img for each source, loaded."""
    page.wait_for_function(
        """([selector, sources]) => {
            const doc = document.querySelector(selector)?.contentDocument;
            const loaded = [...(doc?.images ?? [])]
                .filter((image) => image.complete && image.naturalWidth > 0)
                .map((image) => image.getAttribute("src"));
            return sources.every((source) => loaded.includes(source));
        }""",
        arg=[support.FRAMES, sources],
    )


class ReadingTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors, and gives the seed's unread emails
    back their $seen keyword."""

    def setUp(self):
        super().setUp()
        self.restore_seed_seen_afterwards(UNREAD_SEED_EMAILS)

    def tearDown(self):
        self.assertEqual(self.page_errors, [])


class OpeningThreadTests(ReadingTestCase):
    def test_clicking_a_row_opens_its_thread_oldest_email_first(self):
        page = self.page
        support.open_inbox(page)
        item = support.row_with_subject(page, OFFSITE_AGENDA_ROW)
        thread_id = item.get_attribute("data-thread-id")

        support.open_thread(page, OFFSITE_AGENDA_ROW)

        self.assertEqual(page.evaluate("location.hash"), thread_hash(thread_id))
        expect(page.locator(".mm-thread-subject")).to_have_text(support.seed_subject(OFFSITE_AGENDA[0]))
        expect(page.locator(".mm-email")).to_have_count(len(OFFSITE_AGENDA))
        senders = [support.seed_message(file_name)["From"].addresses[0] for file_name in OFFSITE_AGENDA]
        self.assertEqual(page.locator(".mm-email-name").all_text_contents(), [sender.display_name for sender in senders])
        self.assertEqual(page.locator(".mm-email-address").all_text_contents(), [sender.addr_spec for sender in senders])
        recipients = support.seed_message(OFFSITE_AGENDA[0])["To"].addresses
        expect(page.locator(".mm-email-to").first).to_have_text(
            "To: " + ", ".join(f"{address.display_name} <{address.addr_spec}>" for address in recipients)
        )
        expect(page.locator(".mm-email-cc")).to_have_count(0)
        for index, file_name in enumerate(OFFSITE_AGENDA):
            self.assertIn(first_line(file_name), support.in_email_frame(page, "(doc) => doc.body.textContent", index=index))
        expect(item).to_have_class(re.compile(r"\bis-selected\b"))
        expect(item.locator(".mm-row")).to_have_attribute("aria-current", "true")
        expect(page.locator(".mm-item.is-selected")).to_have_count(1)
        expect(page.locator(".mm-app")).to_have_class(re.compile(r"\bis-reading\b"))

    def test_the_open_threads_row_stays_selected_after_show_more(self):
        page = self.page

        def small_pages(name, arguments):
            if name == "Email/query":
                arguments["limit"] //= 10

        support.change_jmap_requests(page, small_pages)
        support.open_inbox(page)
        support.open_thread(page, LUNCH)
        items = page.locator(".mm-item")
        shown = items.count()
        page.locator(".mm-more").click()
        expect(items).to_have_count(2 * shown)

        item = support.row_with_subject(page, LUNCH)
        expect(item).to_have_class(re.compile(r"\bis-selected\b"))
        expect(item.locator(".mm-row")).to_have_attribute("aria-current", "true")
        expect(page.locator(".mm-item.is-selected")).to_have_count(1)

    def test_an_address_with_a_threads_hash_opens_that_thread_on_load(self):
        page = self.page
        support.open_inbox(page)
        thread_id = support.row_with_subject(page, OFFSITE_AGENDA_ROW).get_attribute("data-thread-id")
        page.goto("about:blank")

        page.goto(support.APP_URL + thread_hash(thread_id))

        expect(page.locator(".mm-thread-subject")).to_have_text(support.seed_subject(OFFSITE_AGENDA[0]))
        expect(page.locator(".mm-email")).to_have_count(len(OFFSITE_AGENDA))
        expect(support.row_with_subject(page, OFFSITE_AGENDA_ROW)).to_have_class(re.compile(r"\bis-selected\b"))

    def test_a_missing_thread_says_it_no_longer_exists(self):
        self.page.goto(support.APP_URL + "#thread=no-such-thread")

        expect(self.page.locator(".mm-reader-note")).to_have_text("This thread no longer exists.")
        expect(self.page.locator(".mm-thread")).to_have_count(0)

    def test_an_email_without_to_recipients_has_no_to_line(self):
        page = self.page
        change_thread_emails(page, lambda found: found.update(to=None))
        support.open_inbox(page)
        support.open_thread(page, LUNCH)

        expect(page.locator(".mm-email")).to_have_count(1)
        expect(page.locator(".mm-email-to")).to_have_count(0)

    def test_a_refused_request_for_a_thread_shows_the_refused_screen(self):
        page = self.page
        posts = []

        def refuse_the_thread(route):
            if route.request.method != "POST":
                route.fallback()
                return
            posts.append(route.request)
            # The page's first two posts find the Inbox and load its threads; the third opens a thread.
            if len(posts) <= 2:
                route.fallback()
            else:
                route.fulfill(status=401)

        support.turn_off_live_updates(page)
        page.route(support.JMAP_API, refuse_the_thread)
        support.open_inbox(page)
        support.row_with_subject(page, LUNCH).locator(".mm-row").click()

        expect(page.locator(".mm-screen h1")).to_have_text("The mail server refused the request")
        self.assertEqual(len(posts), 3)

    def test_the_reader_says_its_loading_while_the_thread_is_requested(self):
        page = self.page
        support.open_inbox(page)
        item = support.row_with_subject(page, LUNCH)
        held = hold_requests_for_thread(page, item.get_attribute("data-thread-id"))

        item.locator(".mm-row").click()

        expect(page.locator(".mm-reader-note")).to_have_text("Loading…")
        wait_until(page, lambda: len(held) == 1)
        held[0].continue_()
        expect(page.locator(".mm-thread-subject")).to_have_text(LUNCH)
        expect(page.locator(".mm-reader-note")).to_have_count(0)

    def test_an_answer_for_a_thread_no_longer_open_is_dropped(self):
        page = self.page
        support.open_inbox(page)
        held = hold_requests_for_thread(page, support.row_with_subject(page, LUNCH).get_attribute("data-thread-id"))
        support.row_with_subject(page, LUNCH).locator(".mm-row").click()
        wait_until(page, lambda: len(held) == 1)
        support.open_thread(page, TRAIL_MAP)
        expect(page.locator(".mm-thread-subject")).to_have_text(TRAIL_MAP)
        trail_map_hash = page.evaluate("location.hash")

        held[0].continue_()
        held[0].request.response().finished()
        # Time for the page to handle the late answer, which changes nothing that can be waited for.
        page.wait_for_timeout(500)

        expect(page.locator(".mm-thread-subject")).to_have_text(TRAIL_MAP)
        expect(support.row_with_subject(page, TRAIL_MAP)).to_have_class(re.compile(r"\bis-selected\b"))
        expect(page.locator(".mm-item.is-selected")).to_have_count(1)
        self.assertEqual(page.evaluate("location.hash"), trail_map_hash)

    def test_a_request_for_a_thread_that_fails_says_why(self):
        page = self.page

        def fail_threads(route):
            if is_request_for_a_thread(route.request):
                route.fulfill(status=500, body="")
            else:
                route.fallback()

        page.route(support.JMAP_API, fail_threads)
        support.open_inbox(page)
        support.row_with_subject(page, LUNCH).locator(".mm-row").click()

        expect(page.locator(".mm-reader-note")).to_have_text(re.compile(r"^Couldn't open this thread: "))
        expect(page.locator(".mm-thread")).to_have_count(0)

    def test_an_email_cut_short_says_so(self):
        page = self.page

        def cut_short(found):
            for body_value in found["bodyValues"].values():
                body_value["isTruncated"] = True

        change_thread_emails(page, cut_short)
        support.open_inbox(page)
        support.open_thread(page, LUNCH)

        expect(page.locator(".mm-email-truncated")).to_have_text("This email is too long to show in full.")

    def test_an_email_with_copied_recipients_shows_its_cc_line(self):
        page = self.page
        change_thread_emails(page, lambda found: found.update(cc=[{"name": "Riley Placeholder", "email": "riley@example.test"}]))
        support.open_inbox(page)
        support.open_thread(page, LUNCH)

        expect(page.locator(".mm-email-cc")).to_have_text("Cc: Riley Placeholder <riley@example.test>")

    def test_an_email_without_a_sender_names_an_unknown_sender(self):
        page = self.page
        change_thread_emails(page, lambda found: found.update({"from": None}))
        support.open_inbox(page)
        support.open_thread(page, LUNCH)

        expect(page.locator(".mm-email-name")).to_have_text("Unknown sender")
        expect(page.locator(".mm-email-address")).to_have_count(0)

    def test_an_email_that_cant_be_shown_says_why_and_the_threads_others_still_show(self):
        page = self.page
        first_subject = support.seed_subject(OFFSITE_AGENDA[0])

        def break_the_first(found):
            if found["subject"] == first_subject:
                found["receivedAt"] = "not a date"

        change_thread_emails(page, break_the_first)
        support.open_inbox(page)
        support.open_thread(page, OFFSITE_AGENDA_ROW)

        emails = page.locator(".mm-email")
        expect(emails).to_have_count(len(OFFSITE_AGENDA))
        expect(page.locator(".mm-email-problem")).to_have_count(1)
        expect(emails.first.locator(".mm-email-problem")).to_have_text(re.compile(r"^Couldn't show this email: \S"))
        expect(page.locator(support.FRAMES)).to_have_count(len(OFFSITE_AGENDA) - 1)
        for index, file_name in enumerate(OFFSITE_AGENDA[1:]):
            self.assertIn(first_line(file_name), support.in_email_frame(page, "(doc) => doc.body.textContent", index=index))


class PlainTextEmailTests(ReadingTestCase):
    def test_its_frame_shows_its_text_and_its_url_as_a_link_to_a_new_tab(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, TRAIL_MAP)

        text = support.in_email_frame(page, "(doc) => doc.querySelector('.mm-text').textContent")
        self.assertIn(first_line("07-trail-map.eml"), text)
        link = support.in_email_frame(
            page,
            """(doc, href) => {
                const link = [...doc.querySelectorAll(".mm-text a")].find((candidate) => candidate.getAttribute("href") === href);
                return link && { text: link.textContent, target: link.getAttribute("target"), rel: link.getAttribute("rel") };
            }""",
            TRAIL_MAP_LINK,
        )
        self.assertEqual(link, {"text": TRAIL_MAP_LINK, "target": "_blank", "rel": "noopener noreferrer"})


class NewsletterTests(ReadingTestCase):
    def setUp(self):
        super().setUp()
        support.open_inbox(self.page)
        support.open_thread(self.page, NEWSLETTER)

    def test_its_frame_has_no_script_no_event_handler_and_no_javascript_link(self):
        found = support.in_email_frame(
            self.page,
            """(doc) => {
                const claim = [...doc.querySelectorAll("a")].find((link) => link.textContent.includes("Claim your free seed packet"));
                return {
                    scripts: doc.querySelectorAll("script").length,
                    handlers: [...doc.querySelectorAll("*")].flatMap((element) =>
                        element.getAttributeNames().filter((name) => name.toLowerCase().startsWith("on"))),
                    claimShown: claim !== undefined,
                    claimHasHref: claim?.hasAttribute("href") ?? null,
                };
            }""",
        )
        self.assertEqual(found, {"scripts": 0, "handlers": [], "claimShown": True, "claimHasHref": False})

    def test_its_own_style_applies(self):
        colour = support.in_email_frame(self.page, "(doc) => doc.defaultView.getComputedStyle(doc.querySelector('h1')).color")
        self.assertEqual(colour, "rgb(60, 110, 71)")

    def test_its_link_whose_address_was_removed_has_the_colour_of_the_text_around_it(self):
        colours = support.in_email_frame(
            self.page,
            """(doc) => {
                const link = [...doc.querySelectorAll("a")].find((candidate) => candidate.textContent.includes("Claim your free seed packet"));
                const style = (element) => doc.defaultView.getComputedStyle(element);
                return { link: style(link).color, paragraph: style(link.closest("p")).color };
            }""",
        )
        self.assertEqual(colours["link"], colours["paragraph"])

    def test_its_frame_is_sandboxed_with_exactly_three_tokens_and_no_scripts(self):
        sandbox = self.page.locator(support.FRAMES).get_attribute("sandbox")
        self.assertEqual(sorted(sandbox.split()), SANDBOX)


class SharedPhotosTests(ReadingTestCase):
    def setUp(self):
        super().setUp()
        support.open_inbox(self.page)
        support.open_thread(self.page, SHARED_PHOTOS)

    def test_its_html_and_svg_links_open_in_a_new_tab_without_an_opener(self):
        links = support.in_email_frame(
            self.page,
            """(doc) => [...doc.querySelectorAll("a")].map((link) => ({
                svg: link.namespaceURI === "http://www.w3.org/2000/svg",
                target: link.getAttribute("target"),
                rel: link.getAttribute("rel"),
            }))""",
        )
        self.assertEqual(sorted(link["svg"] for link in links), [False, True])
        for link in links:
            self.assertEqual(link["target"], "_blank", link)
            self.assertEqual(link["rel"], "noopener noreferrer", link)

    def test_its_html_attachment_isnt_shown(self):
        expect(self.page.locator(".mm-email")).to_have_count(1)
        expect(self.page.locator(support.FRAMES)).to_have_count(1)
        text = support.in_email_frame(self.page, "(doc) => doc.body.textContent")
        self.assertIn("Your photos from the trip are ready", text)
        self.assertNotIn("Album", text)


class RoomBookingTests(ReadingTestCase):
    def test_its_link_to_a_part_of_itself_has_no_address_and_opens_nothing(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, ROOM_BOOKING)

        link = support.in_email_frame(
            page,
            """(doc) => {
                const link = [...doc.querySelectorAll("a")].find((candidate) => candidate.textContent === "Directions to the room");
                return link && { href: link.getAttribute("href"), target: link.getAttribute("target") };
            }""",
        )
        self.assertEqual(link, {"href": None, "target": None})
        page.frame_locator(support.FRAMES).get_by_text("Directions to the room").click()
        # Time for a new tab to open, if the link opened one.
        page.wait_for_timeout(500)
        self.assertEqual(page.context.pages, [page])


class CraftedEmailTests(ReadingTestCase):
    def test_a_style_wrapped_in_an_html_comment_applies(self):
        open_room_booking_as(
            self.page,
            '<html><head><style><!-- p.x { color: rgb(1, 2, 3) } --></style></head><body><p class="x">Styled</p></body></html>',
        )

        colour = support.in_email_frame(self.page, "(doc) => doc.defaultView.getComputedStyle(doc.querySelector('p.x')).color")
        self.assertEqual(colour, "rgb(1, 2, 3)")

    def test_the_emails_body_attributes_and_direction_apply(self):
        open_room_booking_as(
            self.page,
            '<html dir="rtl"><body bgcolor="#123456" style="color: rgb(200, 201, 202)"><p>Right to left</p></body></html>',
        )

        body = support.in_email_frame(
            self.page,
            """(doc) => {
                const style = doc.defaultView.getComputedStyle(doc.body);
                return { background: style.backgroundColor, text: style.color, direction: style.direction };
            }""",
        )
        self.assertEqual(body, {"background": "rgb(18, 52, 86)", "text": "rgb(200, 201, 202)", "direction": "rtl"})

    def test_an_old_style_email_keeps_the_colours_its_body_attributes_give(self):
        open_room_booking_as(
            self.page,
            '<body bgcolor="#000000" text="#ffffff" link="#ffff00" vlink="#ff00ff">'
            '<p>Light on dark, with <a href="https://example.com/">a link</a></p></body>',
        )

        colours = support.in_email_frame(
            self.page,
            """(doc) => {
                const style = (element) => doc.defaultView.getComputedStyle(element);
                return {
                    background: style(doc.body).backgroundColor,
                    paragraph: style(doc.querySelector("p")).color,
                    link: style(doc.querySelector("a")).color,
                };
            }""",
        )
        self.assertEqual(colours, {"background": "rgb(0, 0, 0)", "paragraph": "rgb(255, 255, 255)", "link": "rgb(255, 255, 0)"})

    def test_an_svg_link_to_a_part_of_the_email_has_no_address_and_opens_nothing(self):
        page = self.page
        open_room_booking_as(page, '<svg width="200" height="40"><a xlink:href="#x"><text x="0" y="20">To part x</text></a></svg>')

        link = support.in_email_frame(
            page,
            """(doc) => {
                const link = doc.querySelector("svg a");
                return link && ["href", "xlink:href", "target"].map((name) => link.getAttribute(name));
            }""",
        )
        self.assertEqual(link, [None, None, None])
        page.frame_locator(support.FRAMES).get_by_text("To part x").click()
        # Time for a new tab to open, if the link opened one.
        page.wait_for_timeout(500)
        self.assertEqual(page.context.pages, [page])

    def test_a_body_background_image_loads_with_load_images_and_only_then(self):
        page = self.page
        hits = record_web_requests(page)
        open_room_booking_as(page, f'<body background="{BODY_BACKGROUND}"><p>On a background image</p></body>')
        # Time for anything the frame might still fetch.
        page.wait_for_timeout(500)
        self.assertEqual(hits, [])

        page.locator(".mm-load-images").click()

        wait_until(page, lambda: BODY_BACKGROUND in hits)
        self.assertEqual(support.in_email_frame(page, "(doc) => doc.body.getAttribute('background')"), BODY_BACKGROUND)

    def test_a_form_whose_field_is_named_after_a_method_doesnt_stop_the_email_showing(self):
        page = self.page
        change_thread_emails(page, prepend_to_html('<form><input name="getAttributeNames"></form>'))
        support.open_inbox(page)
        support.open_thread(page, ROOM_BOOKING)

        expect(page.locator(".mm-email-problem")).to_have_count(0)
        self.assertIn("Your booking is confirmed.", support.in_email_frame(page, "(doc) => doc.body.textContent"))

    def test_the_end_of_an_email_taller_than_its_frame_can_be_reached(self):
        open_room_booking_as(
            self.page,
            '<div style="min-height: 100vh">Top</div><p>middle</p><p id="last">Last line</p>',
        )

        reach = self.page.evaluate(
            """async (selector) => {
                // Two frames, for the frame's resize observer to have run.
                for (let frames = 0; frames < 2; frames += 1) {
                    await new Promise(requestAnimationFrame);
                }
                const doc = document.querySelector(selector).contentDocument;
                const view = doc.defaultView;
                const hidesOverflow = (element) => ["hidden", "clip"].includes(view.getComputedStyle(element).overflowY);
                return {
                    within: doc.getElementById("last").getBoundingClientRect().bottom <= view.innerHeight,
                    scrolls: doc.scrollingElement.scrollHeight > doc.scrollingElement.clientHeight &&
                        !hidesOverflow(doc.documentElement) && !hidesOverflow(doc.body),
                };
            }""",
            support.FRAMES,
        )
        self.assertTrue(reach["within"] or reach["scrolls"], reach)


class ClassicScrollbarTests(ReadingTestCase):
    # Headless Chromium hides scrollbars unless told otherwise; most desktop browsers draw them.
    launch_options = {"ignore_default_args": ["--hide-scrollbars"]}

    def test_a_wide_emails_frame_makes_room_for_its_horizontal_scrollbar(self):
        open_room_booking_as(self.page, '<table width="1600"><tr><td>Wide</td></tr></table><p>Below the table</p>')

        sizes = self.page.evaluate(
            """async (selector) => {
                // Two frames, for the frame's resize observer to have run.
                for (let frames = 0; frames < 2; frames += 1) {
                    await new Promise(requestAnimationFrame);
                }
                const doc = document.querySelector(selector).contentDocument;
                const root = doc.documentElement;
                return {
                    scrollbar: doc.defaultView.innerHeight - root.clientHeight,
                    scrollHeight: root.scrollHeight,
                    clientHeight: root.clientHeight,
                };
            }""",
            support.FRAMES,
        )
        if sizes["scrollbar"] == 0:
            self.skipTest("this Chromium draws no scrollbar that takes room, even without --hide-scrollbars")
        self.assertLessEqual(sizes["scrollHeight"], sizes["clientHeight"], sizes)


class DarkModeTests(ReadingTestCase):
    context_options = {"color_scheme": "dark"}

    def test_a_plain_text_email_takes_the_themes_dark_colours(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, TRAIL_MAP)

        colours = frame_colours(page)
        self.assertEqual(colours["background"], support.page_colour(page, "--page"))
        self.assertEqual(colours["text"], support.page_colour(page, "--text"))
        self.assertNotEqual(colours["background"], WHITE)

    def test_the_newsletter_keeps_its_own_light_page(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, NEWSLETTER)

        colours = frame_colours(page)
        self.assertEqual(colours["scheme"], "light")
        self.assertEqual(colours["background"], "rgb(244, 241, 234)")

    def assert_follows_the_dark_scheme(self, prefix):
        page = self.page
        change_thread_emails(page, prepend_to_html(prefix))
        support.open_inbox(page)
        support.open_thread(page, ROOM_BOOKING)

        colours = frame_colours(page)
        self.assertEqual(colours["scheme"], "light dark")
        self.assertNotEqual(colours["background"], WHITE)
        return colours

    def test_an_html_email_declaring_dark_support_in_a_meta_tag_follows_the_dark_scheme(self):
        self.assert_follows_the_dark_scheme(DARK_SUPPORT_META)

    def test_an_html_email_declaring_dark_support_in_its_styles_alone_follows_the_dark_scheme(self):
        colours = self.assert_follows_the_dark_scheme(DARK_SUPPORT_STYLE)
        self.assertEqual(colours["paragraph"], "rgb(1, 2, 3)")

    def test_an_html_email_declaring_dark_support_in_a_supported_color_schemes_meta_tag_follows_the_dark_scheme(self):
        self.assert_follows_the_dark_scheme('<meta name="supported-color-schemes" content="light dark">')

    def test_an_html_email_whose_styles_give_a_light_dark_color_scheme_follows_the_dark_scheme(self):
        self.assert_follows_the_dark_scheme("<style>:root { color-scheme: light dark; }</style>")


class LightModeTests(ReadingTestCase):
    context_options = {"color_scheme": "light"}

    def test_a_plain_text_email_takes_the_themes_light_colours(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, TRAIL_MAP)

        colours = frame_colours(page)
        self.assertEqual(colours["background"], support.page_colour(page, "--page"))
        self.assertEqual(colours["text"], support.page_colour(page, "--text"))

    def test_an_html_email_declaring_dark_support_stays_light(self):
        page = self.page
        change_thread_emails(page, prepend_to_html(DARK_SUPPORT_META + DARK_SUPPORT_STYLE))
        support.open_inbox(page)
        support.open_thread(page, ROOM_BOOKING)

        colours = frame_colours(page)
        self.assertEqual(colours["background"], WHITE)
        self.assertNotEqual(colours["paragraph"], "rgb(1, 2, 3)")


class WebRequestTests(ReadingTestCase):
    def test_opening_the_newsletter_and_the_shared_photos_requests_nothing_from_the_web(self):
        page = self.page
        requested = []
        page.on("request", lambda request: requested.append(request.url))

        support.open_inbox(page)
        support.open_thread(page, NEWSLETTER)
        support.open_thread(page, SHARED_PHOTOS)
        # Time for anything the frames might still fetch.
        page.wait_for_timeout(500)

        self.assertNotEqual(requested, [])
        self.assertEqual([url for url in requested if urllib.parse.urlsplit(url).netloc != APP_HOST], [])


class TrackingEmailTests(ReadingTestCase):
    def setUp(self):
        super().setUp()
        self.hits = record_web_requests(self.page)
        open_room_booking_as(self.page, TRACKING_EMAIL)

    def load_images(self):
        self.page.locator(".mm-load-images").click()
        expect(self.page.locator(".mm-load-images")).to_have_count(0)
        support.wait_for_email_frames(self.page)

    def test_it_requests_nothing_before_load_images(self):
        # Time for anything the frame might still fetch.
        self.page.wait_for_timeout(500)

        self.assertEqual(self.hits, [])

    def test_its_web_addresses_are_moved_aside_before_load_images(self):
        attributes = support.in_email_frame(
            self.page,
            """(doc, moved) => Object.fromEntries(Object.entries(moved).map(([selector, [name]]) => {
                const element = doc.querySelector(selector);
                return [selector, [element.getAttribute(name), element.getAttribute("data-mm-remote-" + name)]];
            }))""",
            MOVED_ASIDE,
        )
        self.assertEqual(attributes, {selector: [None, value] for selector, (_, value) in MOVED_ASIDE.items()})

    def test_load_images_restores_neither_its_own_marker_nor_a_relative_address(self):
        self.load_images()

        images = support.in_email_frame(
            self.page,
            """(doc) => Object.fromEntries(["Spoof", "Relative"].map((alt) => {
                const image = doc.querySelector(`img[alt="${alt}"]`);
                return [alt, [image.getAttribute("src"), image.getAttribute("data-mm-remote-src")]];
            }))""",
        )
        self.assertEqual(images, {"Spoof": [None, None], "Relative": [None, "/relative.png"]})

    def test_after_load_images_a_relative_url_doesnt_load_from_the_apps_server(self):
        self.load_images()

        def relative_hits():
            return [hit for hit in self.hits if urllib.parse.urlsplit(hit).path == "/probe-relative.png"]

        wait_until(self.page, lambda: relative_hits() != [])
        self.assertEqual([hit for hit in relative_hits() if urllib.parse.urlsplit(hit).netloc == APP_HOST], [])


class LoadImagesTests(ReadingTestCase):
    def test_only_an_email_with_web_images_offers_load_images(self):
        page = self.page
        support.open_inbox(page)
        support.open_thread(page, NEWSLETTER)
        expect(page.locator(".mm-load-images")).to_have_count(1)
        expect(page.locator(".mm-load-images")).to_have_text("Load remote content")

        for subject in (LUNCH, TRAIL_MAP):
            support.open_thread(page, subject)
            expect(page.locator(".mm-load-images")).to_have_count(0)

    def test_load_images_requests_the_newsletters_images_and_gives_them_their_src(self):
        page = self.page
        requested = []
        page.route("**/images.example.invalid/**", answer_with_one_pixel(requested))
        support.open_inbox(page)
        support.open_thread(page, NEWSLETTER)
        self.assertEqual(requested, [])
        self.assertEqual(len(NEWSLETTER_IMAGES), 2)

        page.locator(".mm-load-images").click()

        expect(page.locator(".mm-load-images")).to_have_count(0)
        wait_for_loaded_images(page, NEWSLETTER_IMAGES)
        self.assertEqual(sorted(requested), sorted(NEWSLETTER_IMAGES))

    def test_load_images_requests_the_shared_photos_protocol_relative_pixel(self):
        page = self.page
        requested = []
        page.route(SHARED_PHOTOS_PIXEL, answer_with_one_pixel(requested))
        support.open_inbox(page)
        support.open_thread(page, SHARED_PHOTOS)
        self.assertEqual(requested, [])

        page.locator(".mm-load-images").click()

        expect(page.locator(".mm-load-images")).to_have_count(0)
        wait_for_loaded_images(page, ["//example.com/pixel.gif"])
        self.assertEqual(requested, [SHARED_PHOTOS_PIXEL])


class FrameHeightTests(ReadingTestCase):
    def frame_heights(self):
        """Each email frame's height, its document's and its email's, two animation frames from now."""
        return self.page.evaluate(
            """async (selector) => {
                // Two frames, for the frames' resize observers to have run.
                for (let frames = 0; frames < 2; frames += 1) {
                    await new Promise(requestAnimationFrame);
                }
                return [...document.querySelectorAll(selector)].map((frame) => ({
                    frame: frame.getBoundingClientRect().height,
                    document: frame.contentDocument.documentElement.scrollHeight,
                    email: frame.contentDocument.documentElement.getBoundingClientRect().height,
                }));
            }""",
            support.FRAMES,
        )

    def wait_until_each_frame_is_as_tall_as_its_document(self, subject):
        """Waits until each email frame's own images have their src, as none still has the page's
        data-mm-cid or data-mm-part marker, and every image with a src is complete; then until
        each frame is at least as tall as its document. A frame that never is fails as the
        measurement would, with subject and both heights. The emails opened name no cid their
        parts lack."""
        self.page.wait_for_function(
            """(selector) => [...document.querySelectorAll(selector)].every((frame) => {
                const doc = frame.contentDocument;
                return !doc.querySelector("img[data-mm-cid], img[data-mm-part]") &&
                    [...doc.querySelectorAll("img[src]")].every((image) => image.complete);
            })""",
            arg=support.FRAMES,
        )
        try:
            self.page.wait_for_function(
                """(selector) => [...document.querySelectorAll(selector)].every((frame) =>
                    frame.getBoundingClientRect().height >= frame.contentDocument.documentElement.scrollHeight)""",
                arg=support.FRAMES,
            )
        except PlaywrightTimeoutError:
            for height in self.frame_heights():
                self.assertGreaterEqual(height["frame"], height["document"], subject)
            raise

    def assert_each_frame_fits_its_email(self, subject):
        """Each frame shows all of its document, and to within a pixel no more than its email: a
        document's scrollHeight is never less than its frame's height, so the root element's
        own height is the email's."""
        self.wait_until_each_frame_is_as_tall_as_its_document(subject)
        heights = self.frame_heights()
        self.assertNotEqual(heights, [], subject)
        for height in heights:
            self.assertGreater(height["document"], 0, subject)
            self.assertGreaterEqual(height["frame"], height["document"], subject)
            self.assertAlmostEqual(height["frame"], height["email"], delta=1, msg=subject)

    def test_each_frame_fits_its_email(self):
        support.open_inbox(self.page)
        for subject in (NEWSLETTER, OFFSITE_AGENDA_ROW, SHARED_PHOTOS, TRAIL_MAP, LUNCH):
            support.open_thread(self.page, subject)
            self.assert_each_frame_fits_its_email(subject)

    def test_an_email_sized_to_its_frame_fits_its_frame(self):
        support.open_inbox(self.page)
        support.open_thread(self.page, ROOM_BOOKING)
        self.assert_each_frame_fits_its_email(ROOM_BOOKING)

    def test_a_short_emails_frame_is_no_taller_than_the_email(self):
        open_room_booking_as(self.page, "<p>A short email.</p>")
        self.assert_each_frame_fits_its_email("a short email")

    def test_a_frame_grows_when_a_loaded_image_makes_its_email_taller(self):
        page = self.page
        page.route(BANNER, lambda route: route.fulfill(status=200, content_type="image/png", body=support.png(600, 150)))
        open_room_booking_as(page, f'<p>Before the banner</p><img src="{BANNER}" alt=""><p id="end">After the banner</p>')

        page.locator(".mm-load-images").click()

        page.wait_for_function(
            """(selector) => {
                const frame = document.querySelector(selector);
                const doc = frame.contentDocument;
                const banner = doc.querySelector("img");
                const end = doc.getElementById("end");
                return banner?.complete && banner.naturalHeight === 150 && end !== null &&
                    frame.getBoundingClientRect().height >= end.getBoundingClientRect().bottom;
            }""",
            arg=support.FRAMES,
        )


class FrameVisibilityTests(ReadingTestCase):
    def setUp(self):
        super().setUp()
        self.page.add_init_script(FRAME_VISIBILITY_LOG)

    def visibility_log(self):
        return self.page.evaluate("window.frameVisibility")

    def test_a_frame_is_hidden_until_its_email_is_in_it(self):
        support.open_inbox(self.page)
        support.open_thread(self.page, TRAIL_MAP)

        log = self.visibility_log()
        self.assertEqual(log[0], {"change": "childList", "hidden": True, "shown": False})
        self.assertEqual([entry for entry in log if not entry["hidden"] and not entry["shown"]], [])
        expect(self.page.locator(support.FRAMES)).to_be_visible()

    def test_load_images_hides_the_frame_until_its_email_is_back_in_it(self):
        page = self.page
        page.route("**/images.example.invalid/**", answer_with_one_pixel([]))
        support.open_inbox(page)
        support.open_thread(page, NEWSLETTER)
        page.evaluate("window.frameVisibility = []")

        page.locator(".mm-load-images").click()
        wait_for_loaded_images(page, NEWSLETTER_IMAGES)

        # Only Load remote content hides a frame once it is shown, though its resize observer may change
        # its height before and after.
        log = self.visibility_log()
        self.assertIn(True, [entry["hidden"] for entry in log], log)
        self.assertEqual(log[-1], {"change": "attributes", "hidden": False, "shown": True})
        expect(page.locator(support.FRAMES)).to_be_visible()


class NarrowScreenReadingTests(ReadingTestCase):
    context_options = {"viewport": {"width": 390, "height": 800}}

    def open_offsite_agenda(self):
        support.open_inbox(self.page)
        support.open_thread(self.page, OFFSITE_AGENDA_ROW)

    def assert_the_list_is_alone(self):
        expect(self.page.locator(".mm-list-pane")).to_be_visible()
        expect(self.page.locator(".mm-reader")).to_be_hidden()

    def test_an_open_thread_hides_the_list_and_shows_the_reader_with_its_back_link(self):
        self.open_offsite_agenda()

        expect(self.page.locator(".mm-list-pane")).to_be_hidden()
        expect(self.page.locator(".mm-reader")).to_be_visible()
        expect(self.page.locator(".mm-back")).to_be_visible()

    def test_the_back_link_returns_to_the_list(self):
        self.open_offsite_agenda()
        self.page.locator(".mm-back").click()

        self.assert_the_list_is_alone()

    def test_the_browsers_back_button_returns_to_the_list(self):
        self.open_offsite_agenda()
        self.page.go_back()

        self.assert_the_list_is_alone()

    def test_the_back_link_on_a_missing_thread_returns_to_the_list(self):
        page = self.page
        page.goto(support.APP_URL + "#thread=no-such-thread")
        expect(page.locator(".mm-reader-note")).to_have_text("This thread no longer exists.")
        expect(page.locator(".mm-back")).to_be_visible()

        page.locator(".mm-back").click()

        self.assert_the_list_is_alone()


class WideScreenReadingTests(ReadingTestCase):
    context_options = {"viewport": {"width": 1280, "height": 800}}

    def test_the_back_link_is_hidden_beside_the_list(self):
        support.open_inbox(self.page)
        support.open_thread(self.page, OFFSITE_AGENDA_ROW)

        expect(self.page.locator(".mm-back")).to_be_hidden()
        expect(self.page.locator(".mm-list-pane")).to_be_visible()
        expect(self.page.locator(".mm-reader")).to_be_visible()
