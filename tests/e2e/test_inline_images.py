"""An email's own images, shown in its frame from data: URLs: those its HTML points to with cid:
URLs, and those the server lists in its body."""

import base64
import json
import uuid

from playwright.sync_api import expect

import support

POLICY = (
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; "
    "base-uri https://email.invalid"
)
MAX_INLINE_IMAGE_BYTES = 10_000_000
LOGO = support.png(40, 20)
SMALL = support.png(8, 8)
PHOTO = support.png(30, 60)
BANNER = support.png(50, 10)
PDF = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
WEB_IMAGE = "https://images.example.test/banner.png"
DATA_PNG = "data:image/png;base64,"
WHITE = "rgb(255, 255, 255)"


def part(content_type, content, *headers):
    """A MIME part: its headers, then its content. Bytes are base64-encoded; text is kept as it is."""
    if isinstance(content, bytes):
        headers = ("Content-Transfer-Encoding: base64", *headers)
        content = base64.encodebytes(content).decode()
    return "\n".join([f"Content-Type: {content_type}", *headers, "", content])


def multipart(subtype, *parts):
    boundary = uuid.uuid4().hex
    lines = [f'Content-Type: multipart/{subtype}; boundary="{boundary}"', ""]
    for each in parts:
        lines += [f"--{boundary}", each]
    lines.append(f"--{boundary}--")
    return "\n".join(lines)


def message(subject, body):
    """A message to the test account, as bytes with CRLF line endings; body is its top part."""
    headers = [
        "From: Image Sender <images@example.test>",
        f"To: Alice <{support.USER}>",
        f"Subject: {subject}",
        "Date: Fri, 04 Dec 2026 09:00:00 +0000",
        f"Message-ID: <{uuid.uuid4().hex}@example.test>",
        "MIME-Version: 1.0",
    ]
    return ("\n".join(headers) + "\n" + body + "\n").replace("\n", "\r\n").encode()


def html(text):
    return part("text/html; charset=utf-8", text)


def plain(text):
    return part("text/plain; charset=utf-8", text)


def cid_image(data, name, cid):
    return part(f'image/png; name="{name}"', data, f"Content-ID: <{cid}>", f'Content-Disposition: inline; filename="{name}"')


def body_image(data, name):
    # Without Content-Disposition, inside a multipart/mixed, the server lists the image in the body.
    return part(f'image/png; name="{name}"', data)


def pdf(name):
    return part(f'application/pdf; name="{name}"', PDF, f'Content-Disposition: attachment; filename="{name}"')


def logo_and_report():
    """An HTML email showing logo.png by cid:, with report.pdf attached."""
    return multipart(
        "mixed",
        multipart(
            "related",
            html('<p>Our logo:</p><p><img src="cid:logo@example.test" alt="Logo"></p>'),
            cid_image(LOGO, "logo.png", "logo@example.test"),
        ),
        pdf("report.pdf"),
    )


def images_of_both_kinds():
    """An HTML email showing logo.png and small.png by cid:, then photo.png in its body, with
    report.pdf attached."""
    return multipart(
        "mixed",
        multipart(
            "related",
            html(
                '<p>Before the images</p>'
                '<p><img src="cid:logo@example.test" alt="Logo"><img src="cid:small@example.test" alt="Small"></p>'
            ),
            cid_image(LOGO, "logo.png", "logo@example.test"),
            cid_image(SMALL, "small.png", "small@example.test"),
        ),
        body_image(PHOTO, "photo.png"),
        pdf("report.pdf"),
    )


def frame_image(page, selector):
    """The src, markers and size of the img that selector names in the first email frame."""
    return support.in_email_frame(
        page,
        """(doc, selector) => {
            const image = doc.querySelector(selector);
            return image && {
                src: image.getAttribute("src"),
                cid: image.getAttribute("data-mm-cid"),
                part: image.getAttribute("data-mm-part"),
                naturalWidth: image.complete ? image.naturalWidth : 0,
            };
        }""",
        selector,
    )


def frame_images(page, selector):
    """How many imgs selector names in the first email frame."""
    return support.in_email_frame(page, "(doc, selector) => doc.querySelectorAll(selector).length", selector)


def wait_for_shown_image(page, selector):
    """Waits until the img that selector names in the first email frame shows an image from a data: URL."""
    page.wait_for_function(
        """([frames, selector]) => {
            const image = document.querySelector(frames)?.contentDocument?.querySelector(selector);
            return Boolean(image?.getAttribute("src")?.startsWith("data:") && image.complete && image.naturalWidth > 0);
        }""",
        arg=[support.FRAMES, selector],
    )


def data_url_bytes(src):
    return base64.b64decode(src.split(",", 1)[1])


def listed_names(page):
    return page.locator(".mm-attachments .mm-attachment-name")


def record_downloads(page, parts):
    """Records the names of the parts whose blobs the page asks for, in order. Returns the list,
    which grows as they come."""
    names_by_blob = {found["blobId"]: found["name"] for found in parts}
    requested = []

    def record(request):
        requested.extend(name for blob_id, name in names_by_blob.items() if blob_id in request.url)

    page.on("request", record)
    return requested


def part_named(parts, name):
    return next(found for found in parts if found["name"] == name)


class InlineImageTestCase(support.PageTestCase):
    """Every test also checks that the page raised no errors."""

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def import_email(self, body):
        """Imports an email with body into the Inbox for this test alone. Returns its subject and
        its parts."""
        subject = f"Images {uuid.uuid4().hex[:8]}"
        email_id = support.import_email(message(subject, body))
        self.addCleanup(support.destroy_emails, [email_id])
        return subject, support.email_parts(email_id)

    def open_thread(self, subject):
        support.open_inbox(self.page)
        support.open_thread(self.page, subject)


class CidImageTests(InlineImageTestCase):
    def test_an_image_the_html_shows_by_cid_comes_into_its_frame_as_a_png_data_url_and_only_the_pdf_is_listed(self):
        subject, _ = self.import_email(logo_and_report())
        self.open_thread(subject)

        wait_for_shown_image(self.page, 'img[alt="Logo"]')
        image = frame_image(self.page, 'img[alt="Logo"]')
        self.assertTrue(image["src"].startswith(DATA_PNG), image["src"][:40])
        self.assertGreater(image["naturalWidth"], 0)
        self.assertEqual(data_url_bytes(image["src"]), LOGO)
        self.assertIsNone(image["cid"])
        expect(listed_names(self.page)).to_have_text(["report.pdf"])

    def test_a_cid_no_part_has_and_a_cid_of_a_text_part_get_no_src_and_the_text_part_is_listed(self):
        subject, parts = self.import_email(
            multipart(
                "related",
                html(
                    '<p><img src="cid:missing@example.test" alt="Missing">'
                    '<img src="cid:notes@example.test" alt="Notes">'
                    '<img src="cid:logo@example.test" alt="Logo"></p>'
                ),
                cid_image(LOGO, "logo.png", "logo@example.test"),
                part(
                    'text/plain; charset=utf-8; name="notes.txt"',
                    "Some notes",
                    "Content-ID: <notes@example.test>",
                    'Content-Disposition: inline; filename="notes.txt"',
                ),
            )
        )
        downloads = record_downloads(self.page, parts)
        self.open_thread(subject)

        # Every download starts as the email is shown, so once the logo is in, none is to come.
        wait_for_shown_image(self.page, 'img[alt="Logo"]')
        self.assertEqual(downloads, ["logo.png"])
        self.assertEqual(
            frame_image(self.page, 'img[alt="Missing"]'),
            {"src": None, "cid": "cid:missing@example.test", "part": None, "naturalWidth": 0},
        )
        self.assertEqual(
            frame_image(self.page, 'img[alt="Notes"]'),
            {"src": None, "cid": "cid:notes@example.test", "part": None, "naturalWidth": 0},
        )
        expect(listed_names(self.page)).to_have_text(["notes.txt"])

    def test_two_cids_that_name_one_part_in_different_cases_both_show_it_from_one_download(self):
        subject, parts = self.import_email(
            multipart(
                "related",
                html('<p><img src="cid:logo@example.test" alt="Lower"><img src="cid:LOGO@example.test" alt="Upper"></p>'),
                cid_image(LOGO, "logo.png", "logo@example.test"),
            )
        )
        downloads = record_downloads(self.page, parts)
        self.open_thread(subject)

        # Every download starts as the email is shown, so once both images are in, none is to come.
        for alt in ("Lower", "Upper"):
            wait_for_shown_image(self.page, f'img[alt="{alt}"]')
            self.assertEqual(data_url_bytes(frame_image(self.page, f'img[alt="{alt}"]')["src"]), LOGO, alt)
        self.assertEqual(downloads, ["logo.png"])

    def assert_photo_shows_only_where_the_html_names_it(self, subject, parts):
        downloads = record_downloads(self.page, parts)
        self.open_thread(subject)

        # Every download starts as the email is shown, so once the photo is in, none is to come.
        wait_for_shown_image(self.page, 'img[alt="Photo"]')
        image = frame_image(self.page, 'img[alt="Photo"]')
        self.assertTrue(image["src"].startswith(DATA_PNG), image["src"][:40])
        self.assertEqual(data_url_bytes(image["src"]), PHOTO)
        self.assertIsNone(image["cid"])
        self.assertEqual(frame_images(self.page, "img.mm-image"), 0)
        self.assertEqual(downloads, ["photo.png"])
        expect(self.page.locator(".mm-email")).to_have_count(1)
        expect(self.page.locator(".mm-attachments")).to_have_count(0)

    def test_an_inline_image_after_the_text_that_the_html_shows_by_cid_shows_only_there_and_isnt_listed(self):
        # The server lists an inline image after a multipart/alternative in the body only.
        subject, parts = self.import_email(
            multipart(
                "mixed",
                multipart(
                    "alternative",
                    plain("A photo"),
                    html('<p>A photo:</p><img src="cid:photo@example.test" alt="Photo">'),
                ),
                cid_image(PHOTO, "photo.png", "photo@example.test"),
            )
        )
        self.assertEqual(sum(found["name"] == "photo.png" for found in parts), 1, parts)
        self.assert_photo_shows_only_where_the_html_names_it(subject, parts)

    def test_an_image_between_two_html_parts_that_the_html_shows_by_cid_shows_only_there_and_isnt_listed(self):
        # The server lists the image in the body and in the attachments too.
        subject, parts = self.import_email(
            multipart(
                "alternative",
                plain("Before\nAfter"),
                multipart(
                    "mixed",
                    html('<p>Before</p><img src="cid:photo@example.test" alt="Photo">'),
                    cid_image(PHOTO, "photo.png", "photo@example.test"),
                    html("<p>After</p>"),
                ),
            )
        )
        self.assertEqual(sum(found["name"] == "photo.png" for found in parts), 2, parts)
        self.assert_photo_shows_only_where_the_html_names_it(subject, parts)


class ForgedMarkerTests(InlineImageTestCase):
    def test_markers_the_email_writes_itself_are_removed_and_give_its_images_no_src(self):
        logo_part_id = "2"
        subject, parts = self.import_email(
            multipart(
                "related",
                html(
                    '<p><img data-mm-cid="cid:logo@example.test" alt="a">'
                    f'<img DATA-MM-PART="{logo_part_id}" alt="b"></p>'
                    '<p><img src="cid:logo@example.test" alt="Logo"></p>'
                ),
                cid_image(LOGO, "logo.png", "logo@example.test"),
            )
        )
        self.assertEqual(part_named(parts, "logo.png")["partId"], logo_part_id)
        self.open_thread(subject)

        wait_for_shown_image(self.page, 'img[alt="Logo"]')
        self.assertEqual(data_url_bytes(frame_image(self.page, 'img[alt="Logo"]')["src"]), LOGO)
        for alt in ("a", "b"):
            self.assertEqual(
                frame_image(self.page, f'img[alt="{alt}"]'), {"src": None, "cid": None, "part": None, "naturalWidth": 0}, alt
            )


class BodyImageTests(InlineImageTestCase):
    def test_an_image_in_a_multipart_mixed_body_shows_between_its_texts_and_there_is_no_attachment_list(self):
        subject, _ = self.import_email(multipart("mixed", plain("Before the photo"), body_image(PHOTO, "photo.png"), plain("After the photo")))
        self.open_thread(subject)

        wait_for_shown_image(self.page, "img.mm-image")
        body = support.in_email_frame(
            self.page,
            """(doc) => [...doc.body.children].map((child) => ({
                tag: child.localName,
                className: child.className,
                text: child.textContent.trim(),
                alt: child.getAttribute("alt"),
            }))""",
        )
        self.assertEqual(
            body,
            [
                {"tag": "div", "className": "mm-text", "text": "Before the photo", "alt": None},
                {"tag": "img", "className": "mm-image", "text": "", "alt": "photo.png"},
                {"tag": "div", "className": "mm-text", "text": "After the photo", "alt": None},
            ],
        )
        image = frame_image(self.page, "img.mm-image")
        self.assertTrue(image["src"].startswith(DATA_PNG), image["src"][:40])
        self.assertEqual(data_url_bytes(image["src"]), PHOTO)
        self.assertIsNone(image["part"])
        expect(self.page.locator(".mm-email")).to_have_count(1)
        expect(self.page.locator(".mm-attachments")).to_have_count(0)

    def test_an_image_between_two_html_parts_that_the_server_also_lists_as_an_attachment_shows_in_place_and_isnt_listed(self):
        # As Apple Mail sends HTML with an image in it: the server lists the image in the body and
        # in the attachments too.
        subject, parts = self.import_email(
            multipart(
                "alternative",
                plain("Before the photo\nAfter the photo"),
                multipart(
                    "mixed",
                    html("<p>Before the photo</p>"),
                    part(
                        'image/png; name="photo.png"',
                        PHOTO,
                        "Content-ID: <photo@example.test>",
                        'Content-Disposition: inline; filename="photo.png"',
                    ),
                    html("<p>After the photo</p>"),
                ),
            )
        )
        self.assertEqual(sum(found["name"] == "photo.png" for found in parts), 2, parts)
        self.open_thread(subject)

        wait_for_shown_image(self.page, "img.mm-image")
        body = support.in_email_frame(
            self.page, "(doc) => [...doc.body.children].map((child) => [child.localName, child.className, child.textContent])"
        )
        self.assertEqual(body, [["p", "", "Before the photo"], ["img", "mm-image", ""], ["p", "", "After the photo"]])
        image = frame_image(self.page, "img.mm-image")
        self.assertEqual(data_url_bytes(image["src"]), PHOTO)
        self.assertIsNone(image["part"])
        expect(self.page.locator(".mm-email")).to_have_count(1)
        expect(self.page.locator(".mm-attachments")).to_have_count(0)


class DarkModeBodyImageTests(InlineImageTestCase):
    context_options = {"color_scheme": "dark"}

    def test_a_plain_text_email_with_an_image_in_its_body_still_takes_the_themes_dark_colours(self):
        subject, _ = self.import_email(multipart("mixed", plain("Before the photo"), body_image(PHOTO, "photo.png")))
        self.open_thread(subject)

        background = support.in_email_frame(self.page, "(doc) => doc.defaultView.getComputedStyle(doc.documentElement).backgroundColor")
        self.assertEqual(background, support.page_colour(self.page, "--page"))
        self.assertNotEqual(background, WHITE)


class LimitTests(InlineImageTestCase):
    def test_an_image_over_the_size_cap_isnt_shown_and_is_listed(self):
        subject, parts = self.import_email(images_of_both_kinds())
        too_large = {"logo.png", "photo.png"}

        def report_larger_sizes(route):
            if route.request.method != "POST":
                route.fallback()
                return
            response = route.fetch()
            answer = response.json()
            for name, arguments, _ in answer["methodResponses"]:
                if name == "Email/get":
                    for found in arguments["list"]:
                        for each in (found.get("htmlBody") or []) + (found.get("attachments") or []):
                            if each.get("name") in too_large:
                                each["size"] = MAX_INLINE_IMAGE_BYTES + 1
            route.fulfill(response=response, body=json.dumps(answer))

        self.page.route(support.JMAP_API, report_larger_sizes)
        downloads = record_downloads(self.page, parts)
        self.open_thread(subject)

        # Every download starts as the email is shown, so once the small image is in, none is to come.
        wait_for_shown_image(self.page, 'img[alt="Small"]')
        self.assertEqual(downloads, ["small.png"])
        self.assertEqual(frame_image(self.page, 'img[alt="Logo"]')["src"], None)
        self.assertEqual(frame_images(self.page, "img.mm-image"), 0)
        expect(listed_names(self.page)).to_have_text(["photo.png", "logo.png", "report.pdf"])
        sizes = self.page.locator(".mm-attachment-size")
        expect(sizes.nth(0)).to_have_text("10 MB")
        expect(sizes.nth(1)).to_have_text("10 MB")

    def test_without_a_download_url_nothing_shows_inline_and_the_images_are_listed_as_names(self):
        def remove_download_url(route):
            response = route.fetch()
            session = response.json()
            del session["downloadUrl"]
            route.fulfill(response=response, body=json.dumps(session))

        subject, parts = self.import_email(images_of_both_kinds())
        self.page.route("**/.well-known/jmap", remove_download_url)
        downloads = record_downloads(self.page, parts)
        self.open_thread(subject)

        expect(listed_names(self.page)).to_have_text(["photo.png", "logo.png", "small.png", "report.pdf"])
        links = self.page.locator(".mm-attachments .mm-attachment-link")
        self.assertEqual(links.evaluate_all("links => links.map((link) => link.getAttribute('href'))"), [None] * 4)
        # Time for any download the page might still start.
        self.page.wait_for_timeout(500)
        self.assertEqual(downloads, [])
        self.assertEqual(frame_images(self.page, "img.mm-image"), 0)
        for alt in ("Logo", "Small"):
            self.assertEqual(frame_image(self.page, f'img[alt="{alt}"]')["src"], None, alt)


class FailedDownloadTests(InlineImageTestCase):
    def test_an_image_whose_download_fails_stays_empty_and_the_rest_of_the_email_shows_as_usual(self):
        subject, parts = self.import_email(images_of_both_kinds())
        failing = {part_named(parts, name)["blobId"] for name in ("logo.png", "photo.png")}
        failed = []

        def fail(route):
            if any(blob_id in route.request.url for blob_id in failing):
                failed.append(route.request.url)
                route.fulfill(status=500, body="Internal Server Error")
            else:
                route.fallback()

        self.page.route("**/*", fail)
        self.open_thread(subject)

        # Every download starts as the email is shown, so once the small image is in, the failing
        # ones have started too.
        wait_for_shown_image(self.page, 'img[alt="Small"]')
        # Time for the page to take in the failed answers.
        self.page.wait_for_timeout(500)
        self.assertEqual(len(failed), 2, failed)
        self.assertEqual(frame_image(self.page, 'img[alt="Logo"]')["src"], None)
        self.assertEqual(frame_image(self.page, "img.mm-image")["src"], None)
        self.assertIn("Before the images", support.in_email_frame(self.page, "(doc) => doc.body.textContent"))
        expect(listed_names(self.page)).to_have_text(["report.pdf"])
        self.assertTrue(self.page.locator(".mm-attachment-link").get_attribute("href"))
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        expect(self.page.locator(".mm-screen")).to_have_count(0)


class LoadImagesTests(InlineImageTestCase):
    def open_and_load_images(self, subject, own_image):
        """Opens the thread, waits for own_image to show, then loads the email's images from the
        web and waits for the banner to show."""
        self.page.route(WEB_IMAGE, lambda route: route.fulfill(status=200, content_type="image/png", body=BANNER))
        self.open_thread(subject)
        wait_for_shown_image(self.page, own_image)

        self.page.locator(".mm-load-images").click()

        expect(self.page.locator(".mm-load-images")).to_have_count(0)
        self.page.wait_for_function(
            """([frames, address]) => {
                const banner = document.querySelector(frames)?.contentDocument?.querySelector('img[alt="Banner"]');
                return banner?.getAttribute("src") === address && banner.complete && banner.naturalWidth > 0;
            }""",
            arg=[support.FRAMES, WEB_IMAGE],
        )

    def test_after_load_images_the_cid_image_keeps_its_data_url(self):
        subject, _ = self.import_email(
            multipart(
                "related",
                html(f'<p><img src="cid:logo@example.test" alt="Logo"></p><p><img src="{WEB_IMAGE}" alt="Banner"></p>'),
                cid_image(LOGO, "logo.png", "logo@example.test"),
            )
        )
        self.open_and_load_images(subject, 'img[alt="Logo"]')

        image = frame_image(self.page, 'img[alt="Logo"]')
        self.assertTrue(image["src"].startswith(DATA_PNG), image["src"])
        self.assertGreater(image["naturalWidth"], 0)

    def test_after_load_images_the_body_image_keeps_its_data_url(self):
        subject, _ = self.import_email(
            multipart(
                "mixed",
                html(f'<p>Before the photo</p><p><img src="{WEB_IMAGE}" alt="Banner"></p>'),
                body_image(PHOTO, "photo.png"),
            )
        )
        self.open_and_load_images(subject, "img.mm-image")

        image = frame_image(self.page, "img.mm-image")
        self.assertTrue(image["src"].startswith(DATA_PNG), image["src"])
        self.assertEqual(data_url_bytes(image["src"]), PHOTO)
        self.assertIsNone(image["part"])
        self.assertGreater(image["naturalWidth"], 0)


class PolicyTests(InlineImageTestCase):
    def test_the_frames_policy_is_unchanged_once_its_images_are_in(self):
        subject, _ = self.import_email(logo_and_report())
        self.open_thread(subject)
        wait_for_shown_image(self.page, 'img[alt="Logo"]')

        policy = support.in_email_frame(
            self.page, """(doc) => doc.querySelector('meta[http-equiv="Content-Security-Policy"]').getAttribute("content")"""
        )

        self.assertEqual(policy, POLICY)
