"""The message editor: a plugin putting an editor of its own in place of the composer's message field.

Every test that sends sends only to the test account, under a subject of its own, and destroys
every copy afterwards, so the other tests find only the seeded mail.
"""

import json
import re
import uuid

from playwright.sync_api import expect

import support
from test_plugins import PluginPageTestCase
from test_replies import (
    DISCARD_QUESTION,
    ROOM_BOOKING,
    ROOM_BOOKING_FILE,
    WORKSHOP,
    quote,
    text_of,
    written_address,
)

BODY = "Shall we meet at the ferry at nine?"
ALREADY_REPLACED = "setMessageEditor has already been called: the message editor was replaced once."
NOT_READY = "The editor isn't ready."

# A message editor that is a div holding a Bold button, which counts its clicks in
# window.toolClicks, and a textarea, which holds the text. It records each setReadOnly call in
# window.readOnlyCalls. Its element's data-plugin is the path of the plugin that made it.
FIXTURE_EDITOR = """
window.readOnlyCalls ??= [];
window.toolClicks ??= 0;

function fixtureEditor() {
  const tool = document.createElement("button");
  tool.type = "button";
  tool.className = "fixture-tool";
  tool.textContent = "Bold";
  tool.addEventListener("click", () => {
    window.toolClicks += 1;
  });
  const textarea = document.createElement("textarea");
  textarea.setAttribute("aria-label", "Message");
  const element = document.createElement("div");
  element.className = "fixture-editor";
  element.dataset.plugin = new URL(import.meta.url).pathname;
  element.append(tool, textarea);
  return {
    element,
    getText: () => textarea.value,
    setText: (text) => {
      textarea.value = text;
      textarea.setSelectionRange(0, 0);
      textarea.scrollTop = 0;
    },
    focus: () => textarea.focus(),
    setReadOnly: (readOnly) => {
      window.readOnlyCalls.push(readOnly);
      textarea.readOnly = readOnly;
    },
  };
}
"""

REPLACES_THE_EDITOR = FIXTURE_EDITOR + """
export default function (modestmail) {
  modestmail.setMessageEditor(fixtureEditor());
}
"""

# Replaces the editor only when the test calls window.replaceLater().
REPLACES_LATER = FIXTURE_EDITOR + """
export default function (modestmail) {
  window.replaceLater = () => modestmail.setMessageEditor(fixtureEditor());
}
"""

# The fixture editor with a setText that always throws.
FAILING_EDITOR = FIXTURE_EDITOR + f"""
function failingEditor() {{
  return {{
    ...fixtureEditor(),
    setText: () => {{
      throw new Error({json.dumps(NOT_READY)});
    }},
  }};
}}
"""

REPLACES_THE_EDITOR_WITH_A_FAILING_ONE = FAILING_EDITOR + """
export default function (modestmail) {
  modestmail.setMessageEditor(failingEditor());
}
"""

# Like REPLACES_LATER, with the failing editor.
REPLACES_LATER_WITH_A_FAILING_ONE = FAILING_EDITOR + """
export default function (modestmail) {
  window.replaceLater = () => modestmail.setMessageEditor(failingEditor());
}
"""

# What setMessageEditor is given, as JavaScript, by plugins named after the case, and the problem
# it names, in the order setMessageEditor checks.
INVALID_EDITORS = [
    ("null", "null", "setMessageEditor needs an object."),
    ("string", '"editor"', "setMessageEditor needs an object."),
    ("empty", "{}", "setMessageEditor needs element: a DOM Element."),
    (
        "markup-element",
        '{ element: "<textarea></textarea>", getText: noop, setText: noop, focus: noop, setReadOnly: noop }',
        "setMessageEditor needs element: a DOM Element.",
    ),
    ("element-alone", "{ element: textarea }", "setMessageEditor needs getText: a function."),
    ("no-set-text", "{ element: textarea, getText: noop }", "setMessageEditor needs setText: a function."),
    ("no-focus", "{ element: textarea, getText: noop, setText: noop }", "setMessageEditor needs focus: a function."),
    (
        "read-only-not-a-function",
        "{ element: textarea, getText: noop, setText: noop, focus: noop, setReadOnly: true }",
        "setMessageEditor needs setReadOnly: a function.",
    ),
]


def gives_the_editor(expression):
    """A plugin that calls setMessageEditor with expression, which can use a new textarea and a
    function that does nothing."""
    return f"""
export default function (modestmail) {{
  const textarea = document.createElement("textarea");
  const noop = () => {{}};
  modestmail.setMessageEditor({expression});
}}
"""


def room_booking_reply(date_shown):
    """The text a reply to the room booking seed email starts with: its HTML's text, quoted."""
    seed = support.seed_message(ROOM_BOOKING_FILE)
    blocks = re.findall(r"<(h1|h2|p)\b[^>]*>(.*?)</\1>", seed.get_content())
    text = "\n\n".join(re.sub(r"<[^>]+>", "", content) for _, content in blocks)
    sender = written_address(seed["From"].addresses[0])
    return f"\n\nOn {date_shown}, {sender} wrote:\n{quote(text)}"


class MessageEditorTests(PluginPageTestCase):
    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def composer(self):
        return self.page.locator(".mm-composer")

    def field(self, name):
        return self.composer().locator(f"[name={name}]")

    def editor_element(self):
        return self.composer().locator(".fixture-editor")

    def editor(self):
        """The fixture editor's textarea, which holds the text."""
        return self.editor_element().locator("textarea")

    def read_only_calls(self):
        return self.page.evaluate("window.readOnlyCalls")

    def open_composer(self):
        support.open_app(self.page)
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()

    def open_composer_with_the_fixture(self):
        self.serve(["plugins/editor.js"], {"editor.js": REPLACES_THE_EDITOR})
        self.open_composer()

    def open_the_room_booking_with_the_fixture(self):
        self.serve(["plugins/editor.js"], {"editor.js": REPLACES_THE_EDITOR})
        support.open_inbox(self.page)
        support.open_thread(self.page, ROOM_BOOKING)

    def own_subject(self):
        """A subject for this test alone; every email with it is destroyed after the test."""
        subject = f"Message editor test {uuid.uuid4()}"
        self.addCleanup(support.destroy_emails_with_subject, subject)
        return subject

    def answer_the_next_question(self, accept, questions):
        def answer(dialog):
            questions.append(dialog.message)
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        self.page.once("dialog", answer)

    def send_from_the_textarea(self, subject):
        """Writes to the test account in the composer's own textarea, sends it, and checks the sent copy."""
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.field("body").click()
        self.page.keyboard.type(BODY)
        self.composer().locator(".mm-send").click()
        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)

    def message_field(self):
        """The message field, as [tag name, class], then each of its children as [tag name, class, text]."""
        return self.composer().locator(".mm-composer-message").evaluate(
            "(field) => [[field.localName, field.className], "
            "...[...field.children].map((part) => [part.localName, part.className, part.localName === 'span' ? part.textContent : ''])]"
        )

    def expect_the_fixture_in_a_div_field(self):
        self.assertEqual(self.message_field(), [
            ["div", "mm-composer-field mm-composer-message"],
            ["span", "", "Message"],
            ["div", "fixture-editor", ""],
        ])
        self.assertTrue(self.editor_element().evaluate("(element) => element.closest('label') === null"))
        expect(self.composer().locator("textarea[name=body]")).to_have_count(0)

    def test_the_composer_shows_the_plugins_editor_in_a_div_field_in_place_of_the_textarea(self):
        self.open_composer_with_the_fixture()

        self.expect_the_fixture_in_a_div_field()
        expect(self.composer().get_by_role("textbox", name="Message")).to_have_count(1)
        self.assertTrue(self.composer().get_by_role("textbox", name="Message").evaluate(
            "(textbox) => textbox.parentElement.classList.contains('fixture-editor')"
        ))
        expect(self.page.locator(".mm-notice")).to_have_count(0)

    def test_clicks_in_the_message_field_press_none_of_the_plugins_buttons_and_typing_goes_to_its_text(self):
        self.open_composer_with_the_fixture()

        self.composer().locator(".mm-composer-message > span").click()
        self.editor().click()
        self.page.keyboard.type(BODY)

        expect(self.editor()).to_be_focused()
        expect(self.editor()).to_have_value(BODY)
        self.assertEqual(self.page.evaluate("window.toolClicks"), 0)
        expect(self.composer()).to_be_visible()

    def test_text_written_in_the_plugins_editor_is_sent_and_the_editor_is_read_only_around_the_send(self):
        subject = self.own_subject()
        self.open_composer_with_the_fixture()
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.editor().fill(BODY)
        self.assertEqual(self.read_only_calls(), [])

        self.composer().locator(".mm-send").click()

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)
        self.assertEqual(self.read_only_calls(), [True, False])

    def test_control_enter_inside_the_plugins_editor_sends(self):
        subject = self.own_subject()
        self.open_composer_with_the_fixture()
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.editor().fill(BODY)

        self.editor().press("Control+Enter")

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)

    def test_a_reply_fills_the_plugins_editor_with_the_caret_and_scroll_at_the_top_and_focus_in_it(self):
        self.open_the_room_booking_with_the_fixture()

        self.page.locator(".mm-email .mm-reply").click()

        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        date_shown = self.page.locator(".mm-email-date").first.text_content()
        expect(self.editor()).to_have_value(room_booking_reply(date_shown))
        expect(self.editor()).to_be_focused()
        self.assertTrue(self.editor().evaluate("(editor) => editor.scrollHeight > editor.clientHeight"))
        self.assertEqual(self.editor().evaluate("(editor) => [editor.selectionStart, editor.scrollTop]"), [0, 0])

    def test_a_reply_asks_before_replacing_a_message_written_only_in_the_plugins_editor(self):
        questions = []
        self.open_the_room_booking_with_the_fixture()
        self.page.locator(".mm-compose").click()
        self.editor().fill(BODY)
        # The open composer covers the reply button, so a click from page script stands in for a
        # plugin opening a reply while a message is being written.
        reply = self.page.locator(".mm-email .mm-reply")

        self.answer_the_next_question(False, questions)
        reply.evaluate("(button) => button.click()")

        expect(self.composer()).to_have_attribute("aria-label", "New message")
        expect(self.editor()).to_have_value(BODY)
        self.assertEqual(questions, [DISCARD_QUESTION])

        self.answer_the_next_question(True, questions)
        reply.evaluate("(button) => button.click()")

        expect(self.composer()).to_have_attribute("aria-label", "Reply")
        date_shown = self.page.locator(".mm-email-date").first.text_content()
        expect(self.editor()).to_have_value(room_booking_reply(date_shown))
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])

    def test_removing_a_forwards_last_attachment_moves_focus_to_the_plugins_editor(self):
        self.serve(["plugins/editor.js"], {"editor.js": REPLACES_THE_EDITOR})
        support.open_inbox(self.page)
        support.open_thread(self.page, WORKSHOP)
        self.page.locator(".mm-email .mm-forward").click()
        names = self.composer().locator(".mm-composer-attachment-name")
        expect(names).to_have_text(["Attachment", "notes.txt"])
        removes = self.composer().locator(".mm-composer-attachment-remove")

        removes.first.click()
        expect(names).to_have_text(["notes.txt"])
        removes.first.click()

        expect(self.composer().locator(".mm-composer-attachments")).to_have_count(0)
        expect(self.editor()).to_be_focused()

    def test_discard_asks_when_only_the_message_is_written_and_empties_it_on_yes(self):
        questions = []
        self.open_composer_with_the_fixture()
        self.editor().fill(BODY)
        discard = self.composer().locator(".mm-discard")

        self.answer_the_next_question(False, questions)
        discard.click()

        expect(self.composer()).to_be_visible()
        expect(self.editor()).to_have_value(BODY)

        self.answer_the_next_question(True, questions)
        discard.click()

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        expect(self.editor()).to_have_value("")

    def test_escape_inside_the_plugins_editor_asks_when_only_the_message_is_written_and_empties_it_on_yes(self):
        questions = []
        self.open_composer_with_the_fixture()
        self.editor().fill(BODY)

        self.answer_the_next_question(False, questions)
        self.editor().press("Escape")

        expect(self.composer()).to_be_visible()
        expect(self.editor()).to_have_value(BODY)

        self.answer_the_next_question(True, questions)
        self.editor().press("Escape")

        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION, DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        expect(self.editor()).to_have_value("")

    def test_the_plugins_editor_is_read_only_while_sending_and_keeps_its_text_editable_after_a_refused_send(self):
        subject = self.own_subject()
        held = []

        def hold_the_submission(route):
            if route.request.method == "POST" and "EmailSubmission/set" in route.request.post_data:
                held.append(route)
            else:
                route.fallback()

        self.page.route(support.JMAP_API, hold_the_submission)
        self.open_composer_with_the_fixture()
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.editor().fill(BODY)
        self.composer().locator(".mm-send").click()
        for _ in range(100):
            if held:
                break
            self.page.wait_for_timeout(50)
        self.assertEqual(len(held), 1)

        expect(self.editor()).not_to_be_editable()
        self.assertEqual(self.read_only_calls(), [True])

        body = json.loads(held[0].request.post_data)
        for name, arguments, _ in body["methodCalls"]:
            if name == "EmailSubmission/set":
                arguments["create"]["send"]["identityId"] = "no-such-identity"
        held[0].continue_(post_data=json.dumps(body))

        expect(self.composer().locator(".mm-composer-problem")).to_be_visible()
        expect(self.composer()).to_be_visible()
        expect(self.editor()).to_have_value(BODY)
        expect(self.editor()).to_be_editable()
        self.assertEqual(self.read_only_calls(), [True, False])
        self.assertEqual(support.emails_with_subject(subject), [])

    def test_a_second_plugin_that_replaces_the_editor_doesnt_start_and_the_first_ones_editor_stays(self):
        self.serve(
            ["plugins/editor.js", "plugins/second-editor.js"],
            {"editor.js": REPLACES_THE_EDITOR, "second-editor.js": REPLACES_THE_EDITOR},
        )
        self.open_composer()

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            f"The plugin plugins/second-editor.js didn't start: {ALREADY_REPLACED}",
        ])
        expect(self.editor_element()).to_have_count(1)
        expect(self.editor_element()).to_have_attribute("data-plugin", "/plugins/editor.js")

    def test_each_invalid_editor_is_named_in_a_notice_and_a_later_valid_one_still_replaces_the_field(self):
        plugins = [f"plugins/{name}.js" for name, _, _ in INVALID_EDITORS] + ["plugins/editor.js"]
        modules = {f"{name}.js": gives_the_editor(expression) for name, expression, _ in INVALID_EDITORS}
        modules["editor.js"] = REPLACES_THE_EDITOR
        self.serve(plugins, modules)
        self.open_composer()

        expect(self.page.locator(".mm-notice-text")).to_have_text([
            f"The plugin plugins/{name}.js didn't start: {message}" for name, _, message in INVALID_EDITORS
        ])
        expect(self.editor_element()).to_have_count(1)
        expect(self.editor_element()).to_have_attribute("data-plugin", "/plugins/editor.js")

    def test_a_replacement_while_the_composer_is_open_waits_until_it_opens_again(self):
        subject = self.own_subject()
        questions = []
        self.serve(["plugins/later.js"], {"later.js": REPLACES_LATER})
        self.open_composer()
        self.field("body").click()
        self.page.keyboard.type("Hello")

        self.page.evaluate("window.replaceLater()")

        expect(self.field("body")).to_have_value("Hello")
        expect(self.field("body")).to_be_focused()
        expect(self.editor_element()).to_have_count(0)
        self.page.keyboard.type(" world")
        expect(self.field("body")).to_have_value("Hello world")

        self.answer_the_next_question(True, questions)
        self.composer().locator(".mm-discard").click()
        expect(self.composer()).to_be_hidden()
        self.assertEqual(questions, [DISCARD_QUESTION])
        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        self.expect_the_fixture_in_a_div_field()
        expect(self.editor()).to_have_value("")
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.editor().fill(BODY)
        self.composer().locator(".mm-send").click()
        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)

    def test_a_replacement_while_the_composer_is_closed_shows_when_it_next_opens(self):
        self.serve(["plugins/later.js"], {"later.js": REPLACES_LATER})
        self.open_composer()
        self.page.keyboard.press("Escape")
        expect(self.composer()).to_be_hidden()

        self.page.evaluate("window.replaceLater()")
        expect(self.composer().locator("textarea[name=body]")).to_have_count(1)
        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        self.expect_the_fixture_in_a_div_field()
        expect(self.editor()).to_have_value("")

    def test_a_replacement_carries_over_the_text_of_a_composer_closed_without_discarding(self):
        subject = self.own_subject()
        self.serve(["plugins/later.js"], {"later.js": REPLACES_LATER})
        self.open_composer()
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.field("body").click()
        self.page.keyboard.type(BODY)
        self.composer().evaluate("(dialog) => dialog.close()")
        expect(self.composer()).to_be_hidden()

        self.page.evaluate("window.replaceLater()")
        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        self.expect_the_fixture_in_a_div_field()
        expect(self.editor()).to_have_value(BODY)
        self.composer().locator(".mm-send").click()
        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)

    def test_a_replacement_waits_while_an_email_is_being_sent_even_with_the_composer_closed(self):
        subject = self.own_subject()
        held = []

        def hold_the_submission(route):
            if route.request.method == "POST" and "EmailSubmission/set" in route.request.post_data:
                held.append(route)
            else:
                route.fallback()

        self.page.route(support.JMAP_API, hold_the_submission)
        self.serve(["plugins/later.js"], {"later.js": REPLACES_LATER})
        self.open_composer()
        self.field("to").fill(support.USER)
        self.field("subject").fill(subject)
        self.field("body").fill(BODY)
        self.composer().locator(".mm-send").click()
        for _ in range(100):
            if held:
                break
            self.page.wait_for_timeout(50)
        self.assertEqual(len(held), 1)
        self.composer().evaluate("(dialog) => dialog.close()")
        expect(self.composer()).to_be_hidden()

        self.page.evaluate("window.replaceLater()")
        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        expect(self.composer().locator(".mm-send")).to_have_text("Sending…")
        expect(self.composer().locator("label.mm-composer-message > textarea[name=body]")).to_have_count(1)
        expect(self.editor_element()).to_have_count(0)
        expect(self.field("body")).to_have_value(BODY)
        expect(self.field("body")).not_to_be_editable()
        self.assertEqual(self.read_only_calls(), [])

        held[0].continue_()

        expect(self.composer()).to_be_hidden()
        sent, _ = support.wait_until_sent_and_delivered(subject)
        self.assertEqual(text_of(sent).strip(), BODY)
        self.page.locator(".mm-compose").click()
        expect(self.composer()).to_be_visible()
        self.expect_the_fixture_in_a_div_field()

    def test_an_editor_given_at_start_whose_set_text_throws_is_reported_once_and_the_composer_keeps_its_textarea(self):
        subject = self.own_subject()
        self.serve(["plugins/editor.js"], {"editor.js": REPLACES_THE_EDITOR_WITH_A_FAILING_ONE})

        self.open_composer()

        expect(self.page.locator(".mm-notice")).to_have_count(0)
        expect(self.field("body")).to_have_count(1)
        expect(self.editor_element()).to_have_count(0)
        self.assertEqual(len(self.page_errors), 1)
        self.assertIn(NOT_READY, self.page_errors[0])
        self.send_from_the_textarea(subject)
        self.assertEqual(len(self.page_errors), 1)
        self.page_errors.clear()

    def test_an_editor_given_later_whose_set_text_throws_is_reported_once_and_the_composer_keeps_its_textarea(self):
        subject = self.own_subject()
        self.serve(["plugins/later.js"], {"later.js": REPLACES_LATER_WITH_A_FAILING_ONE})
        self.open_composer()
        self.page.keyboard.press("Escape")
        expect(self.composer()).to_be_hidden()
        self.page.evaluate("window.replaceLater()")

        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        expect(self.field("body")).to_have_count(1)
        expect(self.editor_element()).to_have_count(0)
        self.assertEqual(len(self.page_errors), 1)
        self.assertIn(NOT_READY, self.page_errors[0])
        self.send_from_the_textarea(subject)

        self.page.locator(".mm-compose").click()

        expect(self.composer()).to_be_visible()
        expect(self.field("body")).to_have_value("")
        expect(self.editor_element()).to_have_count(0)
        self.assertEqual(len(self.page_errors), 1)
        refusal = self.page.evaluate(
            "() => { try { window.replaceLater(); return null; } catch (error) { return error.message; } }"
        )
        self.assertEqual(refusal, ALREADY_REPLACED)
        self.page_errors.clear()
