"""The composer: writing a new email and sending it.

Every test that sends sends only to the test account, under a subject of its own, and destroys
every copy afterwards, so the other tests find only the seeded mail.
"""

import json
import uuid

from playwright.sync_api import expect

import support

BODY = "Shall we meet at the ferry at nine?"
DISCARD_QUESTION = "Discard this message?"
FIELDS = ("to", "cc", "subject", "body")
SERVER_BUSY = json.dumps({"type": "about:blank", "status": 500, "detail": "Server busy"})


def unique_subject():
    return f"Composer test {uuid.uuid4()}"


def unclear_whether_sent(reason):
    return f"It isn't clear whether this message was sent ({reason}). Check Sent before sending it again."


def text_of(email):
    return "".join(email["bodyValues"][part["partId"]]["value"] for part in email["textBody"])


def calls_named(posts, name):
    """The arguments of every method call with this name among the posts."""
    return [arguments for calls in posts for call_name, arguments, _ in calls if call_name == name]


def responses_with_call_id(answers, call_id):
    """Every method response, as [name, arguments], that answered a call with this id."""
    return [[name, arguments] for responses in answers for name, arguments, answered in responses if answered == call_id]


class ComposerTests(support.PageTestCase):
    def composer(self):
        return self.page.locator(".mm-composer")

    def field(self, name):
        return self.composer().locator(f"[name={name}]")

    def problem(self):
        return self.composer().locator(".mm-composer-problem")

    def open_composer(self):
        support.open_app(self.page)
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()

    def request_close(self):
        """Asks the composer to close the way a close request other than Escape does."""
        self.composer().evaluate("(dialog) => dialog.requestClose()")

    def write(self, to, subject, body=BODY, cc=""):
        self.field("to").fill(to)
        self.field("cc").fill(cc)
        self.field("subject").fill(subject)
        self.field("body").fill(body)

    def expect_fields(self, values):
        for name in FIELDS:
            expect(self.field(name)).to_have_value(values.get(name, ""))

    def own_subject(self):
        """A subject for this test alone; every email with it is destroyed after the test."""
        subject = unique_subject()
        self.addCleanup(support.destroy_emails_with_subject, subject)
        return subject

    def intercept_api(self, edit=None):
        """Passes the page's posts to the JMAP API on to the server, each method call first given
        to edit(name, arguments), if given, to change in place.

        Returns (posts, answers): each post's method calls as sent on, and each answer's method
        responses.
        """
        posts, answers = [], []

        def handle(route):
            if route.request.method != "POST":
                route.fallback()
                return
            body = json.loads(route.request.post_data)
            if edit:
                for name, arguments, _ in body["methodCalls"]:
                    edit(name, arguments)
            posts.append(body["methodCalls"])
            response = route.fetch(post_data=json.dumps(body))
            answers.append(response.json().get("methodResponses", []))
            route.fulfill(response=response)

        self.page.route(support.JMAP_API, handle)
        return posts, answers

    def assert_nothing_created(self, posts):
        self.assertEqual(calls_named(posts, "EmailSubmission/set"), [])
        self.assertEqual([arguments for arguments in calls_named(posts, "Email/set") if "create" in arguments], [])

    def record_questions(self):
        """The messages of the page's confirm dialogs from now on, each answered no."""
        questions = []

        def answer(dialog):
            questions.append(dialog.message)
            dialog.dismiss()

        self.page.on("dialog", answer)
        return questions

    def answer_the_next_question(self, accept, questions):
        def answer(dialog):
            questions.append(dialog.message)
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        self.page.once("dialog", answer)

    def assert_sent_copy(self, sent, subject):
        self.assertEqual([address["email"] for address in sent["from"]], [support.USER])
        self.assertEqual(sent["subject"], subject)
        self.assertEqual(text_of(sent).strip(), BODY)
        self.assertNotIn("$draft", sent["keywords"])
        self.assertNotIn(support.mailbox_ids()["drafts"], sent["mailboxIds"])

    def test_a_new_message_is_sent_and_filed_in_sent(self):
        subject = self.own_subject()
        support.open_app(self.page)
        header = self.page.locator(".mm-header > *").evaluate_all("parts => parts.map(part => part.className)")
        self.assertEqual(header, ["mm-title", "mm-compose", "mm-commands", "mm-account"])
        expect(self.page.locator(".mm-compose")).to_have_text("New message")
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        expect(self.field("to")).to_be_focused()
        expect(self.problem()).to_have_count(0)

        self.write(support.USER, subject)
        self.composer().locator(".mm-send").click()

        expect(self.composer()).to_be_hidden()
        sent, delivered = support.wait_until_sent_and_delivered(subject)
        self.assert_sent_copy(sent, subject)
        self.assertEqual(delivered["subject"], subject)
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.expect_fields({})
        self.assertEqual(self.page_errors, [])

    def test_control_enter_sends(self):
        subject = self.own_subject()
        self.open_composer()

        self.write(support.USER, subject)
        self.field("body").press("Control+Enter")

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assert_sent_copy(sent, subject)
        self.assertEqual(self.page_errors, [])

    def test_a_message_to_cc_alone_has_no_to_header(self):
        subject = self.own_subject()
        self.open_composer()

        self.write("", subject, cc=support.USER)
        self.composer().locator(".mm-send").click()

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertIsNone(sent.get("header:To"))
        self.assertEqual([address["email"] for address in sent["cc"]], [support.USER])
        self.assertEqual(self.page_errors, [])

    def test_the_identitys_reply_to_is_added_to_the_message(self):
        subject = self.own_subject()
        identity = support.user_identity()
        reply_to = [{"name": "Alice Replies", "email": "replies@example.test"}]
        support.update_identity(identity["id"], {"replyTo": reply_to})
        self.addCleanup(support.update_identity, identity["id"], {"replyTo": identity["replyTo"]})
        self.open_composer()

        self.write(support.USER, subject)
        self.composer().locator(".mm-send").click()

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(sent["replyTo"], reply_to)
        self.assertEqual(self.page_errors, [])

    def test_an_invalid_address_is_named_and_nothing_is_sent(self):
        subject = self.own_subject()
        posts, _ = self.intercept_api()
        self.open_composer()

        self.write(f"{support.USER}, bob@", subject)
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_have_text("Check these addresses: bob@")
        self.page.wait_for_timeout(500)
        expect(self.composer()).to_be_visible()
        expect(self.field("to")).to_have_value(f"{support.USER}, bob@")
        self.assert_nothing_created(posts)
        self.assertEqual(self.page_errors, [])

    def test_a_message_needs_a_recipient(self):
        subject = self.own_subject()
        posts, _ = self.intercept_api()
        self.open_composer()

        self.write("", subject)
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_have_text("Add at least one recipient.")
        self.page.wait_for_timeout(500)
        expect(self.composer()).to_be_visible()
        self.assert_nothing_created(posts)
        self.assertEqual(self.page_errors, [])

    def test_plain_enter_in_the_subject_doesnt_send(self):
        subject = self.own_subject()
        posts, _ = self.intercept_api()
        self.open_composer()
        self.write(support.USER, subject)

        self.field("subject").press("Enter")

        self.page.wait_for_timeout(500)
        self.assert_nothing_created(posts)
        expect(self.composer()).to_be_visible()
        self.assertEqual(self.page_errors, [])

    def test_escape_with_nothing_written_closes_without_asking(self):
        questions = self.record_questions()
        self.open_composer()

        self.page.keyboard.press("Escape")

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [])
        self.assertEqual(self.page_errors, [])

    def test_escape_asks_before_discarding_a_written_message(self):
        questions = []
        self.open_composer()
        values = {"to": support.USER, "subject": "Plans for Saturday", "body": BODY}
        self.write(values["to"], values["subject"], values["body"])
        self.field("body").evaluate("(body) => body.setSelectionRange(5, 5)")

        self.answer_the_next_question(False, questions)
        self.page.keyboard.press("Escape")

        expect(self.composer()).to_be_visible()
        self.assertEqual(questions, [DISCARD_QUESTION])
        self.expect_fields(values)
        self.assertEqual(self.field("body").evaluate("(body) => [body.selectionStart, body.selectionEnd]"), [5, 5])

        self.answer_the_next_question(True, questions)
        self.page.keyboard.press("Escape")

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.expect_fields({})
        self.assertEqual(self.page_errors, [])

    def test_an_escape_that_ends_a_composition_neither_asks_nor_closes(self):
        questions = self.record_questions()
        self.open_composer()
        self.field("to").fill(support.USER)
        self.field("body").click()
        cdp = self.page.context.new_cdp_session(self.page)
        escape = {"key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27}

        cdp.send("Input.imeSetComposition", {"text": "かな", "selectionStart": 2, "selectionEnd": 2})
        cdp.send("Input.dispatchKeyEvent", {"type": "rawKeyDown", **escape})
        cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", **escape})

        self.page.wait_for_timeout(300)
        expect(self.composer()).to_be_visible()
        expect(self.field("to")).to_have_value(support.USER)
        self.assertEqual(questions, [])
        self.assertEqual(self.page_errors, [])

    def test_a_close_request_with_nothing_written_closes_without_asking(self):
        questions = self.record_questions()
        self.open_composer()

        self.request_close()

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [])
        self.assertEqual(self.page_errors, [])

    def test_a_close_request_asks_before_discarding_a_written_message(self):
        questions = []
        self.open_composer()
        values = {"to": support.USER, "subject": "Plans for Saturday", "body": BODY}
        self.write(values["to"], values["subject"], values["body"])
        self.field("body").evaluate("(body) => body.setSelectionRange(5, 5)")

        self.answer_the_next_question(False, questions)
        self.request_close()

        expect(self.composer()).to_be_visible()
        self.assertEqual(questions, [DISCARD_QUESTION])
        self.expect_fields(values)
        self.assertEqual(self.field("body").evaluate("(body) => [body.selectionStart, body.selectionEnd]"), [5, 5])

        self.answer_the_next_question(True, questions)
        self.request_close()

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.expect_fields({})
        self.assertEqual(self.page_errors, [])

    def test_while_the_composer_is_open_the_page_behind_it_doesnt_overscroll(self):
        def overscroll():
            return self.page.evaluate(
                "[document.documentElement, document.body]"
                ".map((element) => getComputedStyle(element).overscrollBehaviorY)"
            )

        support.open_app(self.page)
        self.assertEqual(overscroll(), ["auto", "auto"])

        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.assertEqual(overscroll(), ["none", "none"])

        self.composer().locator(".mm-discard").click()
        expect(self.composer()).to_be_hidden()
        self.assertEqual(overscroll(), ["auto", "auto"])
        self.assertEqual(self.page_errors, [])

    def test_discard_asks_before_clearing_the_message(self):
        questions = []
        self.open_composer()
        values = {"to": support.USER, "subject": "Plans for Saturday", "body": BODY}
        self.write(values["to"], values["subject"], values["body"])
        discard = self.composer().locator(".mm-discard")

        self.answer_the_next_question(False, questions)
        discard.click()

        expect(self.composer()).to_be_visible()
        self.expect_fields(values)

        self.answer_the_next_question(True, questions)
        discard.click()

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.expect_fields({})
        self.assertEqual(self.page_errors, [])

    def test_a_failed_send_keeps_the_message(self):
        subject = self.own_subject()

        def fail_the_submission(route):
            if route.request.method == "POST" and "EmailSubmission/set" in route.request.post_data:
                route.fulfill(status=500, content_type="application/problem+json", body=SERVER_BUSY)
            else:
                route.fallback()

        self.page.route(support.JMAP_API, fail_the_submission)
        self.open_composer()
        values = {"to": support.USER, "cc": f"Alice <{support.USER}>", "subject": subject, "body": BODY}
        self.write(values["to"], values["subject"], values["body"], cc=values["cc"])
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_have_text(unclear_whether_sent(f"{support.APP_URL}jmap/ answered HTTP 500: Server busy"))
        expect(self.composer()).to_be_visible()
        self.expect_fields(values)
        send = self.composer().locator(".mm-send")
        expect(send).to_have_text("Send")
        expect(send).not_to_have_attribute("aria-disabled", "true")
        # Whether a submission the server never answered was sent is unknown, so the email stays.
        drafts = support.mailbox_ids()["drafts"]
        self.assertEqual([list(email["mailboxIds"]) for email in support.emails_with_subject(subject)], [[drafts]])
        self.assertEqual(self.page_errors, [])

    def test_a_submission_answer_that_doesnt_say_keeps_the_email(self):
        subject = self.own_subject()

        def answer_the_submission_with_nothing(route):
            if route.request.method != "POST" or "EmailSubmission/set" not in route.request.post_data:
                route.fallback()
                return
            response = route.fetch()
            answer = response.json()
            for method_response in answer["methodResponses"]:
                if method_response[0] == "EmailSubmission/set":
                    method_response[1] = {}
            route.fulfill(response=response, body=json.dumps(answer))

        self.page.route(support.JMAP_API, answer_the_submission_with_nothing)
        self.open_composer()
        self.write(support.USER, subject)
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_have_text(unclear_whether_sent("The mail server didn't say whether it was created."))
        self.expect_fields({"to": support.USER, "subject": subject, "body": BODY})
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assert_sent_copy(sent, subject)
        self.assertEqual(self.page_errors, [])

    def test_a_submission_the_server_refuses_leaves_no_copy_behind(self):
        subject = self.own_subject()

        def send_from_an_identity_that_doesnt_exist(name, arguments):
            if name == "EmailSubmission/set":
                arguments["create"]["send"]["identityId"] = "no-such-identity"

        _, answers = self.intercept_api(send_from_an_identity_that_doesnt_exist)
        self.open_composer()
        self.write(support.USER, subject)
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_be_visible()
        [[name, arguments]] = responses_with_call_id(answers, "send")
        self.assertEqual(name, "EmailSubmission/set")
        refusal = arguments["notCreated"]["send"]
        expect(self.problem()).to_have_text(refusal.get("description") or refusal["type"])
        expect(self.composer()).to_be_visible()
        self.expect_fields({"to": support.USER, "subject": subject, "body": BODY})
        self.assertEqual(support.emails_with_subject(subject), [])
        self.assertEqual(self.page_errors, [])

    def test_a_method_error_on_the_submission_leaves_no_copy_behind(self):
        subject = self.own_subject()

        def submit_to_an_account_that_doesnt_exist(name, arguments):
            if name == "EmailSubmission/set":
                arguments["accountId"] = "no-such-account"

        _, answers = self.intercept_api(submit_to_an_account_that_doesnt_exist)
        self.open_composer()
        self.write(support.USER, subject)
        send = self.composer().locator(".mm-send")

        for attempt in (1, 2):
            send.click()
            expect(self.problem()).to_be_visible()
            expect(send).to_have_text("Send")
            submissions = responses_with_call_id(answers, "send")
            self.assertEqual(len(submissions), attempt)
            self.assertEqual(submissions[-1][0], "error")
            self.assertEqual(support.emails_with_subject(subject), [])
        self.expect_fields({"to": support.USER, "subject": subject, "body": BODY})
        self.assertEqual(self.page_errors, [])

    def test_an_email_the_server_wont_create_shows_the_servers_reason(self):
        subject = self.own_subject()

        def in_no_mailbox(name, arguments):
            if name == "Email/set" and "create" in arguments:
                arguments["create"]["draft"]["mailboxIds"] = {}

        posts, answers = self.intercept_api(in_no_mailbox)
        self.open_composer()
        self.write(support.USER, subject)
        self.composer().locator(".mm-send").click()

        expect(self.problem()).to_be_visible()
        [[name, arguments]] = responses_with_call_id(answers, "draft")
        self.assertEqual(name, "Email/set")
        reason = arguments["notCreated"]["draft"]["description"]
        self.assertTrue(reason)
        expect(self.problem()).to_have_text(reason)
        self.page.wait_for_timeout(500)
        self.assertEqual(calls_named(posts, "EmailSubmission/set"), [])
        self.assertEqual(support.emails_with_subject(subject), [])
        self.assertEqual(self.page_errors, [])

    def test_while_sending_the_message_cant_be_changed_or_discarded(self):
        subject = self.own_subject()
        held = []

        def hold_the_submission(route):
            if route.request.method == "POST" and "EmailSubmission/set" in route.request.post_data:
                held.append(route)
            else:
                route.fallback()

        self.page.route(support.JMAP_API, hold_the_submission)
        questions = self.record_questions()
        self.open_composer()
        values = {"to": support.USER, "subject": subject, "body": BODY}
        self.write(values["to"], values["subject"], values["body"])
        send = self.composer().locator(".mm-send")
        send.click()
        for _ in range(100):
            if held:
                break
            self.page.wait_for_timeout(50)
        self.assertEqual(len(held), 1)

        expect(send).to_have_text("Sending…")
        for name in FIELDS:
            expect(self.field(name)).not_to_be_editable()
        discard = self.composer().locator(".mm-discard")
        expect(discard).to_have_attribute("aria-disabled", "true")
        discard.click(force=True)
        expect(self.composer()).to_be_visible()
        self.expect_fields(values)
        self.assertEqual(questions, [])

        self.page.keyboard.press("Escape")
        expect(self.composer()).to_be_visible()
        self.request_close()
        expect(self.composer()).to_be_visible()
        self.expect_fields(values)
        for name in FIELDS:
            expect(self.field(name)).not_to_be_editable()
        expect(send).to_have_text("Sending…")
        self.assertEqual(questions, [])

        held[0].fulfill(status=500, content_type="application/problem+json", body=SERVER_BUSY)

        expect(self.composer()).to_be_visible()
        expect(self.problem()).to_contain_text("Server busy")
        self.expect_fields(values)
        for name in FIELDS:
            expect(self.field(name)).to_be_editable()
        expect(send).to_have_text("Send")
        self.assertEqual(questions, [])
        self.assertEqual(self.page_errors, [])

    def test_without_submission_there_is_no_new_message_button(self):
        def without_submission(route):
            response = route.fetch()
            session = response.json()
            del session["capabilities"][support.JMAP_SUBMISSION]
            route.fulfill(response=response, body=json.dumps(session))

        self.page.route("**/.well-known/jmap", without_submission)
        support.open_app(self.page)

        expect(self.page.locator(".mm-compose")).to_have_count(0)


class NarrowComposerTests(support.PageTestCase):
    context_options = {"viewport": {"width": 390, "height": 760}}

    def test_the_header_with_the_new_message_button_fits_a_narrow_screen(self):
        support.open_inbox(self.page)

        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 390)
        for part in (".mm-title", ".mm-compose", ".mm-account"):
            box = self.page.locator(part).bounding_box()
            self.assertLessEqual(box["x"] + box["width"], 390, part)

    def test_the_composer_fills_a_narrow_screen(self):
        support.open_app(self.page)
        self.page.locator(".mm-compose").click()

        composer = self.page.locator(".mm-composer")
        expect(composer).to_be_visible()
        self.assertEqual(composer.bounding_box(), {"x": 0, "y": 0, "width": 390, "height": 760})
