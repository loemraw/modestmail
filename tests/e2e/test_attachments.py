"""Each email's attachments, listed under its frame as links that download them. The images an
email shows in its frame aren't listed; without a download URL, nothing is shown that way."""

import json
import re

from playwright.sync_api import Error, expect

import support

WORKSHOP = support.seed_subject("08-workshop-recap.eml")
SHARED_PHOTOS = support.seed_subject("30-shared-photos.eml")
LUNCH_FILE = "02-lunch-tomorrow.eml"
LUNCH = support.seed_subject(LUNCH_FILE)
# Without a download URL, as Stalwart lists them: first the chart the email shows by cid:, which
# has no file name.
WORKSHOP_NAMES = ["Attachment", "notes.txt"]
WORKSHOP_SIZES = ["82 bytes", "194 bytes"]
# Without a download URL, as Stalwart lists them, in an order that is neither by name nor by size.
SHARED_PHOTOS_NAMES = ["Attachment", "snapshot.jpg", "route.svg", "album.html"]
SHARED_PHOTOS_SIZES = ["82 bytes", "303 bytes", "143 bytes", "82 bytes"]
LONG_NAME = "Quarterly_Financial_Report_Q4_2026_FINAL_version_3.pdf"


def seed_attachment(file_name, name):
    """The content of a seed email's attachment, with the CRLF line endings the seed is imported with."""
    for part in support.seed_message(file_name).iter_attachments():
        if part.get_filename() == name:
            return part.get_payload(decode=True).replace(b"\n", b"\r\n")
    raise ValueError(f"{file_name} has no attachment named {name}")


def attachment_link(page, name):
    """The reader's .mm-attachment-link whose name is exactly name."""
    exact = re.compile(f"^{re.escape(name)}$")
    return page.locator(".mm-attachment-link").filter(has=page.locator(".mm-attachment-name", has_text=exact))


def link_attributes(links):
    return links.evaluate_all(
        "links => links.map((link) => ({ href: link.getAttribute('href'), download: link.getAttribute('download') }))"
    )


def rename_attachments(page, new_names):
    """Renames attachments in the server's answers to the page: a part named one of new_names's
    keys gets that key's value as its name."""

    def edit(route):
        if route.request.method != "POST":
            route.fallback()
            return
        response = route.fetch()
        answer = response.json()
        for name, arguments, _ in answer["methodResponses"]:
            if name == "Email/get":
                for found in arguments["list"]:
                    for part in found.get("attachments") or []:
                        part["name"] = new_names.get(part["name"], part["name"])
        route.fulfill(response=response, body=json.dumps(answer))

    page.route(support.JMAP_API, edit)


def remove_download_url(page):
    """Leaves downloadUrl out of the session the page gets."""

    def edit(route):
        response = route.fetch()
        session = response.json()
        del session["downloadUrl"]
        route.fulfill(response=response, body=json.dumps(session))

    page.route("**/.well-known/jmap", edit)


class AttachmentTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors."""

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def open_thread(self, subject):
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)


class AttachmentTests(AttachmentTestCase):
    def test_the_workshop_email_lists_notes_txt_with_its_size_and_not_the_chart_it_shows_by_cid(self):
        self.open_thread(WORKSHOP)

        attachments = self.page.locator(".mm-email-body + ul.mm-attachments")
        expect(attachments).to_have_attribute("aria-label", "Attachments")
        links = attachments.locator("li.mm-attachment > a.mm-attachment-link")
        expect(links.locator(".mm-attachment-name")).to_have_text(["notes.txt"])
        expect(links.locator(".mm-attachment-size")).to_have_text(["194 bytes"])
        expect(links).to_have_text(["notes.txt 194 bytes"])
        attributes = link_attributes(links)
        self.assertEqual([link["download"] for link in attributes], ["notes.txt"])
        self.assertTrue(attributes[0]["href"], attributes)

    def test_an_attachment_without_a_name_is_listed_as_attachment_and_downloads_as_attachment(self):
        rename_attachments(self.page, {"notes.txt": None})
        self.open_thread(WORKSHOP)

        links = self.page.locator(".mm-attachments .mm-attachment-link")
        expect(links.locator(".mm-attachment-name")).to_have_text(["Attachment"])
        attributes = link_attributes(links)
        self.assertEqual(attributes[0]["download"], "attachment")
        self.assertTrue(attributes[0]["href"], attributes)

    def test_without_a_download_url_the_shared_photos_email_lists_its_attachments_in_the_order_the_server_gives_them(self):
        remove_download_url(self.page)
        self.open_thread(SHARED_PHOTOS)

        links = self.page.locator(".mm-attachments .mm-attachment-link")
        expect(links.locator(".mm-attachment-name")).to_have_text(SHARED_PHOTOS_NAMES)
        expect(links.locator(".mm-attachment-size")).to_have_text(SHARED_PHOTOS_SIZES)

    def test_an_email_without_attachments_has_no_attachment_list(self):
        self.restore_seed_seen_afterwards([LUNCH_FILE])
        self.open_thread(LUNCH)

        expect(self.page.locator(".mm-email")).to_have_count(1)
        expect(self.page.locator(".mm-attachments")).to_have_count(0)

    def test_clicking_notes_txt_downloads_its_text_as_notes_txt(self):
        self.open_thread(WORKSHOP)

        with self.page.expect_download() as download_info:
            attachment_link(self.page, "notes.txt").click()

        download = download_info.value
        self.assertEqual(download.suggested_filename, "notes.txt")
        with open(download.path(), "rb") as file:
            self.assertEqual(file.read(), seed_attachment("08-workshop-recap.eml", "notes.txt"))

    def test_an_attachment_named_dot_dot_still_downloads_its_own_content(self):
        rename_attachments(self.page, {"notes.txt": ".."})
        self.open_thread(WORKSHOP)

        with self.page.expect_download() as download_info:
            attachment_link(self.page, "..").click()

        with open(download_info.value.path(), "rb") as file:
            self.assertEqual(file.read(), seed_attachment("08-workshop-recap.eml", "notes.txt"))

    def test_the_album_html_links_address_answers_as_application_octet_stream(self):
        self.open_thread(SHARED_PHOTOS)
        address = attachment_link(self.page, "album.html").get_attribute("href")

        content_type = self.page.evaluate("async (address) => (await fetch(address)).headers.get('Content-Type')", address)

        self.assertEqual(content_type, "application/octet-stream")

    def test_opening_the_album_html_links_address_as_a_page_downloads_it_even_without_content_disposition(self):
        self.open_thread(SHARED_PHOTOS)
        address = attachment_link(self.page, "album.html").get_attribute("href")
        tab = self.page.context.new_page()
        dialogs = []

        def record_dialog(dialog):
            dialogs.append(dialog.message)
            dialog.dismiss()

        # Without the server's Content-Disposition, only the type the address names keeps the
        # browser from showing the file.
        def without_content_disposition(route):
            response = route.fetch()
            headers = {name: value for name, value in response.headers.items() if name.lower() != "content-disposition"}
            route.fulfill(response=response, headers=headers)

        tab.on("dialog", record_dialog)
        tab.route(lambda url: url == address, without_content_disposition)

        with tab.expect_download() as download_info:
            # goto fails when the address starts a download instead of loading a page.
            with self.assertRaises(Error):
                tab.goto(address)

        self.assertEqual(download_info.value.suggested_filename, "album.html")
        self.assertEqual(tab.url, "about:blank")
        self.assertEqual(tab.evaluate("document.body?.childElementCount ?? 0"), 0)
        self.assertEqual(dialogs, [])

    def test_without_a_download_url_attachments_show_their_names_and_sizes_but_arent_links(self):
        remove_download_url(self.page)
        self.open_thread(WORKSHOP)

        links = self.page.locator(".mm-attachments .mm-attachment-link")
        expect(links.locator(".mm-attachment-name")).to_have_text(WORKSHOP_NAMES)
        expect(links.locator(".mm-attachment-size")).to_have_text(WORKSHOP_SIZES)
        self.assertEqual(link_attributes(links), [{"href": None, "download": None}] * len(WORKSHOP_NAMES))


class NarrowScreenAttachmentTests(AttachmentTestCase):
    context_options = {"viewport": {"width": 390, "height": 800}}

    def test_a_long_name_wraps_so_the_reader_doesnt_scroll_sideways_and_the_size_stays_on_screen(self):
        rename_attachments(self.page, {"notes.txt": LONG_NAME})
        self.open_thread(WORKSHOP)
        link = attachment_link(self.page, LONG_NAME)
        expect(link).to_have_count(1)

        reader = self.page.locator(".mm-reader")
        # Only downwards, to bring the attachments into view: scrolling sideways would hide an overflow.
        reader.evaluate("(reader) => { reader.scrollTop = reader.scrollHeight; }")
        widths = reader.evaluate("(reader) => ({ scrollWidth: reader.scrollWidth, clientWidth: reader.clientWidth })")
        self.assertLessEqual(widths["scrollWidth"], widths["clientWidth"], widths)
        size = link.locator(".mm-attachment-size").bounding_box()
        viewport = self.page.viewport_size
        self.assertGreaterEqual(size["x"], 0, size)
        self.assertGreaterEqual(size["y"], 0, size)
        self.assertLessEqual(size["x"] + size["width"], viewport["width"], size)
        self.assertLessEqual(size["y"] + size["height"], viewport["height"], size)
