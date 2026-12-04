import re

from playwright.sync_api import expect

import support
from support import HOSTILE, NEWSLETTER, OFFSITE_AGENDA, ROOM_BOOKING, TRAIL_MAP, WORKSHOP_RECAP

NEWSLETTER_HTML = support.html_body(NEWSLETTER.emails[-1])
REMOTE_IMAGES = re.findall(r'<img[^>]*\ssrc="(https?://[^"]+)"', NEWSLETTER_HTML)
NEWSLETTER_LINK = re.search(r'<a href="(https://[^"]+)"', NEWSLETTER_HTML).group(1)
TRAIL_MAP_LINK = re.search(r"https://\S+", support.text_body(TRAIL_MAP.emails[-1])).group(0)
HOSTILE_FIRST_LINE = re.search(r"<p>([^<]+)</p>", support.html_body(HOSTILE.emails[-1])).group(1)
SVG_PART = next(part for part in HOSTILE.emails[-1].message.walk() if part.get_content_type() == "image/svg+xml")
JPG_PART = next(part for part in HOSTILE.emails[-1].message.walk() if part.get_content_type() == "image/jpg")
RASTER_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]


class NewsletterShowsWithoutScriptsOrRemoteImages(support.AppTestCase):
    def setUp(self):
        super().setUp()
        self.dialogs = []
        self.page.on("dialog", self.dismiss_dialog)
        support.open_thread(self.page, NEWSLETTER)

    def dismiss_dialog(self, dialog):
        self.dialogs.append(dialog.message)
        dialog.dismiss()

    def test_its_frame_is_sandboxed_without_allow_scripts(self):
        sandbox = self.page.locator(support.FRAMES).get_attribute("sandbox")
        self.assertIsNotNone(sandbox)
        self.assertNotIn("allow-scripts", sandbox.split())

    def test_no_dialog_ever_opens(self):
        self.assertEqual(self.dialogs, [])

    def test_no_script_onerror_or_javascript_link_is_left_in_its_frame(self):
        html = support.in_email_frame(self.page, "(doc) => doc.documentElement.outerHTML").lower()
        self.assertNotIn("<script", html)
        self.assertNotIn("onerror", html)
        self.assertNotIn("javascript:", html)

    def test_its_remote_images_have_data_mm_remote_src_and_no_src(self):
        images = support.in_email_frame(
            self.page,
            """(doc) => [...doc.images].map((image) =>
                [image.getAttribute("data-mm-remote-src"), image.getAttribute("src")])""",
        )
        self.assertEqual(len(REMOTE_IMAGES), 2)
        self.assertLessEqual(set(REMOTE_IMAGES), {remote for remote, _ in images})
        for remote, src in images:
            if remote is not None:
                self.assertIsNone(src, remote)

    def test_its_https_link_opens_in_a_new_tab(self):
        target = support.in_email_frame(
            self.page,
            "(doc, href) => [...doc.links].find((link) => link.getAttribute('href') === href).getAttribute('target')",
            NEWSLETTER_LINK,
        )
        self.assertEqual(target, "_blank")


class InlineImageAndAttachmentTests(support.AppTestCase):
    def setUp(self):
        super().setUp()
        support.open_thread(self.page, WORKSHOP_RECAP)

    def test_an_inline_image_shows_from_the_email_itself_as_a_blob(self):
        [content_id] = support.seeded_content_ids(WORKSHOP_RECAP)
        image = support.in_email_frame(
            self.page,
            """(doc, contentId) => {
                const image = [...doc.images].find((candidate) => candidate.getAttribute("data-mm-cid") === contentId);
                return image && { src: image.getAttribute("src"), width: image.naturalWidth };
            }""",
            content_id,
        )
        self.assertIsNotNone(image)
        self.assertTrue(image["src"].startswith("blob:"), image["src"])
        self.assertGreater(image["width"], 0)

    def test_only_notes_txt_is_listed_and_clicking_it_downloads_the_seeded_notes(self):
        attachments = self.page.locator(".mm-attachment")
        expect(attachments).to_have_count(1)
        expect(attachments).to_have_text(re.compile(r"^notes\.txt "))
        with self.page.expect_download() as download_info:
            attachments.click()
        download = download_info.value
        self.assertEqual(download.suggested_filename, "notes.txt")
        with open(download.path(), "rb") as file:
            content = file.read().decode()
        self.assertEqual(content.replace("\r\n", "\n"), support.seeded_attachment(WORKSHOP_RECAP, "notes.txt"))


class ThreadTests(support.AppTestCase):
    def test_a_thread_shows_its_three_emails_oldest_first_with_the_newests_subject_on_top(self):
        page = self.page
        support.open_thread(page, OFFSITE_AGENDA)
        self.assertEqual(len(OFFSITE_AGENDA.emails), 3)
        expect(page.locator(".mm-email")).to_have_count(3)
        addresses = page.locator(".mm-email .mm-email-address").all_text_contents()
        self.assertEqual(addresses, [f"<{seed_email.sender.addr_spec}>" for seed_email in OFFSITE_AGENDA.emails])
        for index, seed_email in enumerate(OFFSITE_AGENDA.emails):
            shown = support.in_email_frame(page, "(doc) => doc.body.textContent", index=index)
            self.assertIn(support.text_body(seed_email).strip().splitlines()[0], shown)
        expect(page.locator(".mm-thread-subject")).to_have_text(OFFSITE_AGENDA.emails[-1].subject)


class PlainTextTests(support.AppTestCase):
    def setUp(self):
        super().setUp()
        support.open_thread(self.page, TRAIL_MAP)

    def test_its_frame_uses_the_themes_reader_colours(self):
        colours = support.in_email_frame(
            self.page,
            """(doc) => {
                const style = doc.defaultView.getComputedStyle(doc.body);
                return [style.color, style.backgroundColor];
            }""",
        )
        expected = [support.page_colour(self.page, "--reader-text"), support.page_colour(self.page, "--reader-page")]
        self.assertEqual(colours, expected)

    def test_its_link_opens_in_a_new_tab(self):
        target = support.in_email_frame(
            self.page,
            """(doc, href) => [...doc.querySelectorAll(".mm-text a")]
                .find((link) => link.getAttribute("href") === href)?.getAttribute("target")""",
            TRAIL_MAP_LINK,
        )
        self.assertEqual(target, "_blank")


class RemoteImagesTests(support.AppTestCase):
    def test_loading_remote_images_for_a_sender_restores_their_src_and_the_frame_then_allows_https_images(self):
        page = self.page
        support.open_thread(page, NEWSLETTER)
        support.run_command(page, "Load remote images from this sender")
        page.wait_for_function(
            """([selector, sources]) => {
                const doc = document.querySelector(selector)?.contentDocument;
                const shown = [...(doc?.images ?? [])].map((image) => image.getAttribute("src"));
                return sources.every((source) => shown.includes(source));
            }""",
            arg=[support.FRAMES, REMOTE_IMAGES],
        )
        still_waiting = support.in_email_frame(
            page,
            """(doc, sources) => [...doc.images]
                .filter((image) => sources.includes(image.getAttribute("data-mm-remote-src"))).length""",
            REMOTE_IMAGES,
        )
        self.assertEqual(still_waiting, 0)
        policy = support.in_email_frame(
            page, """(doc) => doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content"""
        )
        directives = [directive.split() for directive in policy.split(";")]
        image_sources = next(words[1:] for words in directives if words[:1] == ["img-src"])
        self.assertIn("https:", image_sources)


class DarkModeTests(support.AppTestCase):
    context_options = {"color_scheme": "dark"}

    def test_links_in_an_html_email_use_reader_html_link(self):
        page = self.page
        support.open_thread(page, NEWSLETTER)
        link_colour = support.page_colour(page, "--reader-html-link")
        self.assertEqual(link_colour, "rgb(26, 95, 180)")
        shown = support.in_email_frame(
            page,
            """(doc, href) => {
                const link = [...doc.links].find((candidate) => candidate.getAttribute("href") === href);
                return doc.defaultView.getComputedStyle(link).color;
            }""",
            NEWSLETTER_LINK,
        )
        self.assertEqual(shown, link_colour)


class HostileEmailTests(support.AppTestCase):
    def setUp(self):
        super().setUp()
        support.open_thread(self.page, HOSTILE)

    def blob_sources(self):
        sources = support.in_email_frame(
            self.page,
            """(doc) => [...doc.querySelectorAll("[src]")]
                .map((element) => element.getAttribute("src")).filter((src) => src.startsWith("blob:"))""",
        )
        self.assertNotEqual(sources, [], "The email's PNG part should show inline as a blob.")
        return sources

    def blob_type(self, source):
        return self.page.evaluate(
            "(url) => fetch(url).then((response) => response.blob()).then((blob) => blob.type)", source
        )

    def test_every_blob_source_in_its_frame_is_a_raster_image(self):
        for source in self.blob_sources():
            self.assertIn(self.blob_type(source), RASTER_TYPES, source)

    def test_its_image_jpg_part_shows_inline_as_an_image_jpeg_blob(self):
        image = support.in_email_frame(
            self.page,
            """(doc, contentId) => {
                const image = [...doc.images].find((candidate) => candidate.getAttribute("data-mm-cid") === contentId);
                return image && { src: image.getAttribute("src"), width: image.naturalWidth };
            }""",
            str(JPG_PART["Content-ID"]).strip("<>"),
        )
        self.assertIsNotNone(image)
        self.assertTrue((image["src"] or "").startswith("blob:"), image)
        self.assertGreater(image["width"], 0)
        self.assertEqual(self.blob_type(image["src"]), "image/jpeg")

    def test_its_svg_part_is_not_shown_inline_and_is_listed_as_an_attachment(self):
        content_id = str(SVG_PART["Content-ID"]).strip("<>")
        shown = support.in_email_frame(
            self.page,
            """(doc, contentId) => [...doc.images]
                .filter((image) => image.getAttribute("data-mm-cid") === contentId)
                .filter((image) => image.hasAttribute("src")).length""",
            content_id,
        )
        self.assertEqual(shown, 0)
        name = re.compile(f"^{re.escape(SVG_PART.get_filename())} ")
        expect(self.page.locator(".mm-attachment").filter(has_text=name)).to_have_count(1)

    def test_opening_its_blob_urls_in_a_new_page_runs_no_script(self):
        for source in self.blob_sources():
            dialogs = []

            def dismiss(dialog):
                dialogs.append(dialog.message)
                dialog.dismiss()

            other = self.context.new_page()
            self.addCleanup(other.close)
            other.on("dialog", dismiss)
            other.goto(source)
            self.assertEqual(dialogs, [], source)

    def test_every_link_html_and_svg_opens_in_a_new_tab_without_an_opener(self):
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
            self.assertEqual(sorted((link["rel"] or "").split()), ["noopener", "noreferrer"], link)

    def test_clicking_its_svg_link_opens_a_popup_and_leaves_the_frame_on_the_email(self):
        page = self.page
        point = page.evaluate(
            """(selector) => {
                const frame = document.querySelector(selector);
                const link = frame.contentDocument.querySelector("svg a");
                link.scrollIntoView({ block: "center" });
                const outer = frame.getBoundingClientRect();
                const inner = link.getBoundingClientRect();
                return { x: outer.left + inner.left + inner.width / 2, y: outer.top + inner.top + inner.height / 2 };
            }""",
            support.FRAMES,
        )
        with page.expect_popup() as popup:
            page.mouse.click(point["x"], point["y"])
        popup.value.close()
        self.assertIn(HOSTILE_FIRST_LINE, support.in_email_frame(page, "(doc) => doc.body.textContent"))

    def test_its_protocol_relative_image_has_data_mm_remote_src_and_no_src(self):
        image = support.in_email_frame(
            self.page,
            """(doc) => {
                const attributes = (image) => [image.getAttribute("src"), image.getAttribute("data-mm-remote-src")];
                const isPixel = (value) => value?.includes("example.com/pixel.gif");
                const image = [...doc.images].find((candidate) => attributes(candidate).some(isPixel));
                return image && { src: image.getAttribute("src"), remote: image.getAttribute("data-mm-remote-src") };
            }""",
        )
        self.assertIsNotNone(image)
        self.assertIsNotNone(image["remote"])
        self.assertIsNone(image["src"])


class TallEmailTests(support.AppTestCase):
    def test_its_frame_keeps_one_height_under_2000_px(self):
        page = self.page
        support.open_thread(page, ROOM_BOOKING)
        frame = page.locator(support.FRAMES)
        height = frame.evaluate("(frame) => frame.getBoundingClientRect().height")
        page.wait_for_timeout(1000)
        self.assertEqual(frame.evaluate("(frame) => frame.getBoundingClientRect().height"), height)
        self.assertLess(height, 2000)


class LongEmailTests(support.AppTestCase):
    # Short, so that the room-booking email runs well past one screen of the reader.
    context_options = {"viewport": {"width": 1280, "height": 300}}

    def setUp(self):
        super().setUp()
        support.open_thread(self.page, ROOM_BOOKING)

    def directions_in_view(self):
        return """(selector) => {
            const frame = document.querySelector(selector);
            const heading = frame.contentDocument.getElementById("directions");
            const reader = document.querySelector(".mm-reader").getBoundingClientRect();
            const top = frame.getBoundingClientRect().top;
            const box = heading.getBoundingClientRect();
            return top + box.top >= reader.top - 1 && top + box.bottom <= reader.bottom + 1;
        }"""

    def test_clicking_its_contents_link_scrolls_the_reader_to_directions_and_opens_no_page(self):
        page = self.page
        opened = []

        def record(new_page):
            opened.append(new_page.url)

        self.context.on("page", record)
        self.addCleanup(self.context.remove_listener, "page", record)
        self.assertFalse(page.evaluate(self.directions_in_view(), support.FRAMES))

        point = page.evaluate(
            """(selector) => {
                const frame = document.querySelector(selector);
                const link = frame.contentDocument.querySelector('a[href="#directions"]');
                link.scrollIntoView({ block: "center" });
                const outer = frame.getBoundingClientRect();
                const inner = link.getBoundingClientRect();
                return { x: outer.left + inner.left + inner.width / 2, y: outer.top + inner.top + inner.height / 2 };
            }""",
            support.FRAMES,
        )
        page.mouse.click(point["x"], point["y"])
        page.wait_for_function(self.directions_in_view(), arg=support.FRAMES)
        self.assertEqual(opened, [])

    def test_refresh_from_the_command_bar_keeps_the_readers_scroll_position(self):
        page = self.page
        reader = page.locator(".mm-reader")
        middle = reader.evaluate(
            """(reader) => {
                reader.scrollTop = (reader.scrollHeight - reader.clientHeight) / 2;
                return reader.scrollTop;
            }"""
        )
        self.assertGreater(middle, 0)
        shown_before = page.locator(support.FRAMES).element_handle()

        support.run_command(page, "Refresh")
        page.wait_for_function("(frame) => !frame.isConnected", arg=shown_before)
        support.wait_for_email_frames(page, len(ROOM_BOOKING.emails))
        settled = page.evaluate(
            """async ([selector, middle]) => {
                // Within 50 px for ten frames in a row, so that a jump after the restore would show.
                const reader = document.querySelector(selector);
                let steady = 0;
                for (let frames = 0; steady < 10 && frames < 600; frames += 1) {
                    await new Promise(requestAnimationFrame);
                    steady = Math.abs(reader.scrollTop - middle) <= 50 ? steady + 1 : 0;
                }
                return reader.scrollTop;
            }""",
            [".mm-reader", middle],
        )
        self.assertLessEqual(abs(settled - middle), 50)
