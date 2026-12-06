"""Runs in the explorer's browser container: the daemon that holds the session's page, and the
client that explore.py runs through docker exec to talk to it.

    python3 tests/explore/inside.py serve --device laptop|phone --config PATH
    python3 tests/explore/inside.py opening      the observation made as the page opened
    python3 tests/explore/inside.py do STEP...   takes the step, then observes the page
    python3 tests/explore/inside.py coverage     the coverage report so far
    python3 tests/explore/inside.py finish       the report, also written to coverage.txt and coverage.json

The daemon serves the app with the dev server, opens it in Chromium, and then listens on SOCKET:
one JSON request and one JSON response per connection. The client exits with UNREACHABLE when no
daemon answers. docs/exploring.md describes the steps and the observations.
"""

import argparse
import asyncio
import difflib
import email.message
import email.policy
import email.utils
import json
import os
import re
import shlex
import socket
import sys
import time
import traceback
import urllib.parse

from playwright.async_api import Error as PlaywrightError
from playwright.async_api import TimeoutError as PlaywrightTimeoutError
from playwright.async_api import async_playwright

EXPLORE = os.path.dirname(os.path.abspath(__file__))
REPOSITORY = os.path.dirname(os.path.dirname(EXPLORE))
# tests/e2e comes before this file's own folder, so "inside" below is the end-to-end tests' inside.py.
sys.path.insert(0, os.path.join(REPOSITORY, "tests", "e2e"))

import coverage  # noqa: E402
import inside as e2e_inside  # noqa: E402
import support  # noqa: E402

SOCKET = "/tmp/explore.sock"
UNREACHABLE = 3
OUTPUT = support.OUTPUT
OUTPUT_ON_HOST = "tests/explore/output"
FILES_FOLDER = "/tmp/explore-files"
APP_ORIGIN = support.APP_URL.rstrip("/")

DEVICES = {
    "laptop": {"viewport": {"width": 1280, "height": 800}},
    "phone": {
        "viewport": {"width": 390, "height": 844},
        "device_scale_factor": 2,
        "is_mobile": True,
        "has_touch": True,
    },
}

ACTION_TIMEOUT = 5_000
PAGE_ANSWER_SECONDS = 5
DAEMON_ANSWER_SECONDS = 60
QUIET_SECONDS = 0.3
SETTLE_LIMIT_SECONDS = 5
SCROLL_PIXELS = 600
TOUCH_MOVES_PER_SWIPE = 10
TOUCH_MOVE_SECONDS = 0.03
FINGER_HOLD_SECONDS = 0.2
NARROWEST_OUTSIDE_PIXELS = 16
LONGEST_WAIT_SECONDS = 30
MOST_CHANGED_LINES = 80
MOST_LISTED_MATCHES = 10

FOCUS_TAKES_TYPING = """(() => {
  const field = document.activeElement;
  if (field === null || field.disabled || field instanceof HTMLIFrameElement) {
    return false;
  }
  if (field instanceof HTMLTextAreaElement) {
    return !field.readOnly;
  }
  if (field instanceof HTMLInputElement) {
    return !field.readOnly && ["text", "search", "email", "url", "tel", "password", "number"].includes(field.type);
  }
  return field.isContentEditable;
})()"""

LARGEST_STRIP_OUTSIDE_DIALOG = """(() => {
  const dialogs = document.querySelectorAll("dialog:modal");
  if (dialogs.length === 0) {
    return null;
  }
  const box = dialogs[dialogs.length - 1].getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  const clamp = (value, most) => Math.min(Math.max(value, 0), most);
  const top = clamp(box.top, height);
  const bottom = clamp(box.bottom, height);
  const left = clamp(box.left, width);
  const right = clamp(box.right, width);
  const strips = [
    { x: width / 2, y: top / 2, thickness: top, area: width * top },
    { x: width / 2, y: (bottom + height) / 2, thickness: height - bottom, area: width * (height - bottom) },
    { x: left / 2, y: height / 2, thickness: left, area: left * height },
    { x: (right + width) / 2, y: height / 2, thickness: width - right, area: (width - right) * height },
  ];
  return strips.reduce((largest, strip) => (strip.area > largest.area ? strip : largest));
})()"""


def files_to_choose():
    """The files a file picker can be given, by name."""
    return {
        "notes.txt": b"Things to bring\n- a towel\n- the trail map\n- snacks for four\n",
        "photo.png": support.png(64, 48),
        "report.pdf": b"%PDF-1.4\n% A placeholder report.\n%%EOF\n",
    }


def incoming_email(subject):
    """A plain-text email from outside to the test account, as RFC 5322 bytes."""
    message = email.message.EmailMessage()
    message["From"] = "Sam Sender <sam@example.test>"
    message["To"] = support.USER
    message["Subject"] = subject
    message["Date"] = email.utils.formatdate()
    message["Message-ID"] = email.utils.make_msgid(domain="example.test")
    message.set_content("Hi,\n\nThis one just arrived.\n\nSam\n")
    return message.as_bytes(policy=email.policy.SMTP)


class StepFailed(Exception):
    """A step that couldn't be taken; its message says why."""


class PageDidNotAnswer(StepFailed):
    """A question to the page that got no answer in time, as when a browser dialog has paused it."""


class Session:
    """The session's one page, and what the explorer keeps between steps: the last screen, the
    browser dialog or file picker waiting for an answer, what went wrong since the last step and
    the coverage so far."""

    def __init__(self, page, cdp, touch):
        self.page = page
        self.cdp = cdp
        self.touch = touch
        self.lock = asyncio.Lock()
        self.steps_taken = 0
        self.opening = None
        self.screen = ""
        self.browser_dialog = None
        self.file_chooser = None
        self.pending_action = None
        self.action_met_browser_dialog = False
        self.browser_dialog_opened = asyncio.Event()
        self.problems = []
        self.requests_in_flight = set()
        self.last_request_ended = 0.0
        self.main_frame = None
        self.self_navigations = 0
        self.navigated_since_last_step = False
        self.readings = coverage.Readings(
            lambda: cdp.send("Profiler.takePreciseCoverage"),
            lambda path: coverage.read_source(os.path.join(REPOSITORY, path)),
            APP_ORIGIN,
            PAGE_ANSWER_SECONDS,
        )
        self.steps = {
            "look": self.look,
            "click": self.click,
            "tap": self.tap,
            "press": self.press,
            "type": self.type_text,
            "scroll": self.scroll,
            "resize": self.resize,
            "back": self.go_back,
            "forward": self.go_forward,
            "reload": self.reload,
            "wait": self.wait,
            "receive": self.receive,
            "choose": self.choose,
            "answer": self.answer,
        }
        page.on("dialog", self.on_browser_dialog)
        page.on("filechooser", self.on_file_chooser)
        page.on("pageerror", self.on_page_error)
        page.on("console", self.on_console_message)
        page.on("request", self.on_request)
        page.on("requestfinished", self.on_request_ended)
        page.on("requestfailed", self.on_request_failed)
        page.on("response", self.on_response)
        cdp.on("Page.frameRequestedNavigation", self.on_navigation_requested)

    def on_navigation_requested(self, navigation):
        """Chromium sends this only for navigations the page starts itself, never for the
        explorer's own back, forward and reload."""
        if navigation["frameId"] == self.main_frame:
            self.self_navigations += 1
            self.navigated_since_last_step = True

    def on_browser_dialog(self, dialog):
        self.browser_dialog = dialog
        if self.pending_action is not None:
            self.action_met_browser_dialog = True
        self.browser_dialog_opened.set()

    def on_file_chooser(self, file_chooser):
        self.file_chooser = file_chooser

    def on_page_error(self, error):
        self.problems.append(f"uncaught {error.name}: {error.message}")

    def on_console_message(self, message):
        if message.type in ("error", "warning"):
            self.problems.append(f"console {message.type}: {message.text}")

    def on_request(self, request):
        if request.resource_type != "eventsource":
            self.requests_in_flight.add(request)

    def on_request_ended(self, request):
        self.requests_in_flight.discard(request)
        self.last_request_ended = time.monotonic()

    def on_request_failed(self, request):
        self.on_request_ended(request)
        self.problems.append(f"{request.method} {short_url(request.url)} failed: {request.failure}")

    def on_response(self, response):
        if response.status >= 400:
            self.problems.append(f"{response.request.method} {short_url(response.url)} {response.status}")

    async def handle_connection(self, reader, writer):
        request = json.loads(await reader.read())
        async with self.lock:
            # A bug in one request mustn't end the session.
            try:
                response = {"ok": True, "text": await self.handle_request(request)}
            except Exception:
                traceback.print_exc()
                response = {"ok": False, "text": f"The explorer failed:\n{traceback.format_exc()}"}
        writer.write(json.dumps(response).encode())
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async def handle_request(self, request):
        command = request["command"]
        if command == "opening":
            return self.opening
        if command == "do":
            return await self.do(request["step"])
        if command == "coverage":
            return await self.coverage_report()
        if command == "finish":
            return await self.finish()
        raise ValueError(f"Unknown command {command!r}")

    async def open_app(self):
        await self.send("Page.enable")
        self.main_frame = (await self.send("Page.getFrameTree"))["frameTree"]["frame"]["id"]
        await self.send("Profiler.enable")
        await self.send("Profiler.startPreciseCoverage", {"callCount": True, "detailed": True})
        try:
            await self.act(lambda: self.page.goto(support.APP_URL))
            outcome = "done"
        except StepFailed as failure:
            outcome = f"failed: {failure}"
        self.opening = await self.observe("start", outcome, whole_screen=True)

    async def do(self, words):
        self.steps_taken += 1
        try:
            await self.take_step(words)
            outcome = "done"
        except StepFailed as failure:
            outcome = f"failed: {failure}"
        return await self.observe(shlex.join(words), outcome, whole_screen=words[:1] == ["look"])

    async def coverage_report(self):
        """The report so far, after a new reading when the page can give one."""
        if self.browser_dialog is None:
            try:
                await self.take_coverage()
            except PageDidNotAnswer:
                # The note below says what the report leaves out.
                pass
        note = ""
        if self.browser_dialog is not None:
            dialog = self.browser_dialog
            note = (
                f'The newest reading waits for the {dialog.type} "{dialog.message}" to be answered; '
                "this report leaves out what ran since the one before.\n"
            )
        elif self.readings.pending is not None:
            note = "A reading is still waiting for the page; this report leaves out what ran since the one before.\n"
        return note + self.readings.report(self.self_navigations)

    async def finish(self):
        note = ""
        if self.browser_dialog is not None:
            dialog = self.browser_dialog
            note = f'The {dialog.type} "{dialog.message}" was waiting; stop dismissed it to take the last reading.\n'
            try:
                await self.answer_browser_dialog(yes=False)
            except StepFailed:
                # How the step that opened the dialog ends doesn't change the report.
                pass
        text = note + await self.coverage_report()
        with open(os.path.join(OUTPUT, "coverage.txt"), "w") as file:
            file.write(text)
        with open(os.path.join(OUTPUT, "coverage.json"), "w") as file:
            json.dump({"self_navigations": self.self_navigations, "files": self.readings.summary()}, file)
        return text

    async def take_step(self, words):
        if not words:
            raise StepFailed(f"no step given; the steps are {', '.join(self.steps)}")
        name, arguments = words[0], words[1:]
        if name not in self.steps:
            raise StepFailed(f"there is no step {name}; the steps are {', '.join(self.steps)}")
        if self.browser_dialog is not None and name not in ("answer", "look"):
            raise StepFailed(
                f'a {self.browser_dialog.type} is waiting for an answer: "{self.browser_dialog.message}"; '
                "use answer yes or answer no"
            )
        if self.file_chooser is not None and name not in ("choose", "look"):
            raise StepFailed("a file picker is open; use choose FILE... or choose none")
        await self.steps[name](arguments)

    async def look(self, arguments):
        expect_arguments(arguments, 0, "look")

    async def click(self, arguments):
        if arguments == ["outside"]:
            x, y = await self.point_outside_dialog("click")
            await self.act(lambda: self.page.mouse.click(x, y))
            return
        target = await self.find(arguments, "click")
        await self.act(target.click)

    async def tap(self, arguments):
        if not self.touch:
            raise StepFailed("this session started on a laptop, which has no touch screen; use click")
        if arguments == ["outside"]:
            x, y = await self.point_outside_dialog("tap")
            await self.act(lambda: self.page.touchscreen.tap(x, y))
            return
        target = await self.find(arguments, "tap")
        await self.act(target.tap)

    async def press(self, arguments):
        (keys,) = expect_arguments(arguments, 1, "press KEYS")
        if self.touch:
            if len(keys) != 1 and keys not in ("Enter", "Backspace"):
                raise StepFailed(
                    f"a phone's on-screen keyboard has no \"{keys}\" key; "
                    "in a phone session, press takes only Enter, Backspace or a single character"
                )
            await self.expect_focus_takes_typing()
        await self.act(lambda: self.page.keyboard.press(keys))

    async def type_text(self, arguments):
        (text,) = expect_arguments(arguments, 1, "type TEXT, quoted if it has spaces")
        if self.touch:
            await self.expect_focus_takes_typing()
        await self.act(lambda: self.page.keyboard.type(text))

    async def scroll(self, arguments):
        (direction,) = expect_arguments(arguments, 1, "scroll up|down", choices=("up", "down"))
        viewport = self.page.viewport_size
        if self.touch:
            x, middle_y = viewport["width"] / 2, viewport["height"] / 2
            lower, upper = middle_y + SCROLL_PIXELS / 2, middle_y - SCROLL_PIXELS / 2
            # A finger that moves up the screen scrolls the page down.
            start_y, end_y = (lower, upper) if direction == "down" else (upper, lower)

            async def send_touch(kind, y=None):
                points = [] if y is None else [{"x": x, "y": y}]
                await self.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

            # A finger that moves fast, or lifts while it moves, flings the page on after it lifts.
            async def drag_finger():
                await send_touch("touchStart", start_y)
                for move in range(1, TOUCH_MOVES_PER_SWIPE + 1):
                    await asyncio.sleep(TOUCH_MOVE_SECONDS)
                    await send_touch("touchMove", start_y + (end_y - start_y) * move / TOUCH_MOVES_PER_SWIPE)
                await asyncio.sleep(FINGER_HOLD_SECONDS)
                await send_touch("touchEnd")

            await self.act(drag_finger)
            return

        async def turn_wheel():
            await self.page.mouse.move(viewport["width"] / 2, viewport["height"] / 2)
            await self.page.mouse.wheel(0, SCROLL_PIXELS if direction == "down" else -SCROLL_PIXELS)

        await self.act(turn_wheel)

    async def resize(self, arguments):
        (device,) = expect_arguments(arguments, 1, "resize laptop|phone", choices=tuple(DEVICES))
        await self.act(lambda: self.page.set_viewport_size(DEVICES[device]["viewport"]))

    async def go_back(self, arguments):
        expect_arguments(arguments, 0, "back")
        await self.take_coverage()
        await self.act(self.page.go_back)

    async def go_forward(self, arguments):
        expect_arguments(arguments, 0, "forward")
        await self.take_coverage()
        await self.act(self.page.go_forward)

    async def reload(self, arguments):
        expect_arguments(arguments, 0, "reload")
        await self.take_coverage()
        await self.act(self.page.reload)

    async def wait(self, arguments):
        usage = f"wait SECONDS, up to {LONGEST_WAIT_SECONDS}"
        (text,) = expect_arguments(arguments, 1, usage)
        try:
            seconds = float(text)
        except ValueError:
            raise StepFailed(f"use {usage}") from None
        if not 0 <= seconds <= LONGEST_WAIT_SECONDS:
            raise StepFailed(f"use {usage}")
        await asyncio.sleep(seconds)

    async def receive(self, arguments):
        (subject,) = expect_arguments(arguments, 1, "receive SUBJECT")
        try:
            await asyncio.to_thread(support.import_email, incoming_email(subject))
        except (RuntimeError, OSError) as error:
            raise StepFailed(f"the mail server didn't take the email: {error}") from None

    async def choose(self, arguments):
        if self.file_chooser is None:
            raise StepFailed("no file picker is open")
        names = list(files_to_choose())
        if not arguments:
            raise StepFailed(f"use choose FILE... or choose none; the files are {', '.join(names)}")
        chooser = self.file_chooser
        if arguments == ["none"]:
            # A person who closes the picker without choosing makes the browser fire cancel at the input.
            await self.act(lambda: chooser.element.dispatch_event("cancel"))
        else:
            unknown = [name for name in arguments if name not in names]
            if unknown:
                raise StepFailed(f"there is no file {unknown[0]}; the files are {', '.join(names)}")
            paths = [os.path.join(FILES_FOLDER, name) for name in arguments]
            await self.act(lambda: chooser.set_files(paths))
        self.file_chooser = None

    async def answer(self, arguments):
        if self.browser_dialog is None:
            raise StepFailed("no browser dialog is waiting")
        (reply,) = expect_arguments(arguments, 1, "answer yes|no", choices=("yes", "no"))
        await self.answer_browser_dialog(yes=reply == "yes")

    async def answer_browser_dialog(self, yes):
        """Answers the browser dialog that is waiting, then waits for the step that opened it, if one did."""
        dialog, self.browser_dialog = self.browser_dialog, None
        self.browser_dialog_opened.clear()
        if yes:
            # A person who presses OK in a prompt without typing gives its default text.
            await dialog.accept(dialog.default_value)
        else:
            await dialog.dismiss()
        if self.pending_action is not None:
            await self.wait_for_pending_action()

    async def find(self, arguments, verb):
        """The one element with role whose accessible name holds name, or the Nth of them."""
        if len(arguments) not in (2, 3):
            raise StepFailed(f"use {verb} ROLE NAME [N]")
        role, name = arguments[:2]
        matches = self.page.get_by_role(role, name=name)
        try:
            count = await self.from_page(matches.count())
        except PlaywrightError as error:
            raise StepFailed(playwright_problem(error)) from None
        if count == 0:
            raise StepFailed(f'no {role} whose name holds "{name}"')
        if len(arguments) == 3:
            number = int(arguments[2]) if arguments[2].isdigit() else 0
            if not 1 <= number <= count:
                raise StepFailed(f'N must be from 1 to {count}: {count} {role} elements have names holding "{name}"')
            return matches.nth(number - 1)
        if count > 1:
            listed = [
                f"  {index + 1}. {await accessible_name(matches.nth(index))}"
                for index in range(min(count, MOST_LISTED_MATCHES))
            ]
            raise StepFailed(
                f'{count} {role} elements have names holding "{name}"; add N to say which:\n' + "\n".join(listed)
            )
        return matches

    async def point_outside_dialog(self, verb):
        """The middle of the largest strip of the window that the open dialog leaves free."""
        strip = await self.evaluate_value(LARGEST_STRIP_OUTSIDE_DIALOG)
        if strip is None:
            raise StepFailed(f"no dialog is open, so there is no outside to {verb}")
        if strip["thickness"] < NARROWEST_OUTSIDE_PIXELS:
            raise StepFailed(f"the dialog fills the window, so there is no outside to {verb}")
        return strip["x"], strip["y"]

    async def expect_focus_takes_typing(self):
        """Fails the step unless a field one can type in has the focus, as a phone shows its keyboard only then."""
        if not await self.evaluate_value(FOCUS_TAKES_TYPING):
            raise StepFailed(
                "a phone shows its keyboard only while a field you can type in has the focus; tap one first"
            )

    async def act(self, action):
        """Starts action, then waits until it ends or opens a browser dialog."""
        self.action_met_browser_dialog = False
        self.browser_dialog_opened.clear()
        self.pending_action = asyncio.ensure_future(action())
        await self.wait_for_pending_action()

    async def wait_for_pending_action(self):
        opened = asyncio.ensure_future(self.browser_dialog_opened.wait())
        await asyncio.wait({self.pending_action, opened}, return_when=asyncio.FIRST_COMPLETED)
        opened.cancel()
        if not self.pending_action.done():
            return
        action, self.pending_action = self.pending_action, None
        try:
            action.result()
        except PlaywrightTimeoutError as error:
            # An action that opens a browser dialog waits for the answer, and its timeout can run out
            # meanwhile, though the action itself was done.
            if not self.action_met_browser_dialog:
                raise StepFailed(playwright_problem(error)) from None
        except PlaywrightError as error:
            raise StepFailed(playwright_problem(error)) from None

    async def observe(self, step, outcome, whole_screen):
        unsettled = await self.settle()
        lines = [f"Step {self.steps_taken}: {step}", outcome]
        if unsettled:
            lines.append(unsettled)
        lines.append(f"Address: {self.address()}")
        if self.navigated_since_last_step:
            lines.append("The page reloaded or left on its own; code that ran in it since the last reading isn't counted.")
            self.navigated_since_last_step = False
        if self.browser_dialog is None:
            try:
                return as_text(lines + await self.page_lines(whole_screen))
            except (PlaywrightError, PageDidNotAnswer) as error:
                if self.browser_dialog is None:
                    problem = playwright_problem(error) if isinstance(error, PlaywrightError) else str(error)
                    return as_text(lines + self.take_problems() + [f"The page couldn't be read: {problem}"])
        lines.append(f'Browser dialog waiting: {self.browser_dialog.type} "{self.browser_dialog.message}"')
        lines.append("The page is paused until the dialog is answered, so it can't be read or photographed.")
        return as_text(lines + self.take_problems())

    async def page_lines(self, whole_screen):
        """The observation's lines that read the page, from the file picker to the screenshot."""
        lines = []
        if self.file_chooser is not None:
            lines.append(f"File picker open (multiple: {'yes' if self.file_chooser.is_multiple() else 'no'})")
        await self.take_coverage()
        lines.append(f"Open dialogs: {await self.open_dialogs()}")
        lines.append(f"Focus: {await self.focus()}")
        screen = await self.screen_lines(whole_screen)
        screenshot = f"step-{self.steps_taken:03}.png"
        await self.page.screenshot(path=os.path.join(OUTPUT, screenshot))
        return lines + self.take_problems() + screen + [f"Screenshot: {OUTPUT_ON_HOST}/{screenshot}"]

    async def settle(self):
        """Waits until no request has been in flight for QUIET_SECONDS. Returns a note on what was
        still in flight after SETTLE_LIMIT_SECONDS, or None."""
        started = time.monotonic()
        while True:
            now = time.monotonic()
            if not self.requests_in_flight and now - max(started, self.last_request_ended) >= QUIET_SECONDS:
                return None
            if now - started >= SETTLE_LIMIT_SECONDS:
                busy = sorted(f"{request.method} {short_url(request.url)}" for request in self.requests_in_flight)
                waiting_for = ", ".join(busy) if busy else "requests that kept starting"
                return f"Not settled after {SETTLE_LIMIT_SECONDS} seconds; still waiting for {waiting_for}"
            await asyncio.sleep(0.05)

    def address(self):
        if not self.page.url.startswith(support.APP_URL):
            return self.page.url
        fragment = urllib.parse.urlsplit(self.page.url).fragment
        return f"#{fragment}" if fragment else "/"

    def take_problems(self):
        problems, self.problems = self.problems, []
        if not problems:
            return []
        return ["Errors since the last step:", *(f"  {problem}" for problem in problems)]

    async def open_dialogs(self):
        count = await self.evaluate_value("document.querySelectorAll('dialog[open]').length")
        names = []
        for index in range(count):
            _, name = await self.accessibility_node(f"document.querySelectorAll('dialog[open]')[{index}]")
            names.append(f'"{name}"')
        return ", ".join(names) or "none"

    async def focus(self):
        node = await self.accessibility_node("document.activeElement === document.body ? null : document.activeElement")
        if node is None:
            return "the page"
        role, name = node
        return f'{role} "{name}"'

    async def from_page(self, question):
        """question's answer; raises PageDidNotAnswer when none comes within PAGE_ANSWER_SECONDS."""
        try:
            return await asyncio.wait_for(question, PAGE_ANSWER_SECONDS)
        except TimeoutError:
            raise PageDidNotAnswer(f"the page didn't answer within {PAGE_ANSWER_SECONDS} seconds") from None

    async def send(self, method, params=None):
        """Sends a Chrome DevTools Protocol command to the page."""
        return await self.from_page(self.cdp.send(method, params))

    async def evaluate_value(self, expression):
        found = await self.send("Runtime.evaluate", {"expression": expression, "returnByValue": True})
        return found["result"].get("value")

    async def accessibility_node(self, expression):
        """The role and accessible name Chromium gives the element expression evaluates to, or None
        when it evaluates to no element."""
        found = await self.send("Runtime.evaluate", {"expression": expression})
        object_id = found["result"].get("objectId")
        if object_id is None:
            return None
        tree = await self.send("Accessibility.getPartialAXTree", {"objectId": object_id, "fetchRelatives": False})
        node = tree["nodes"][0]
        return node.get("role", {}).get("value", ""), node.get("name", {}).get("value", "")

    async def screen_lines(self, whole_screen):
        screen = await self.page.locator("body").aria_snapshot()
        previous, self.screen = self.screen, screen
        if whole_screen:
            return ["Screen:", *screen.splitlines()]
        return ["Screen:", *screen_changes(previous, screen)]

    async def take_coverage(self):
        try:
            await self.readings.take()
        except TimeoutError:
            raise PageDidNotAnswer(f"the page didn't answer within {PAGE_ANSWER_SECONDS} seconds") from None


def as_text(lines):
    return "\n".join(lines) + "\n"


def expect_arguments(arguments, count, usage, choices=None):
    if len(arguments) != count or (choices is not None and arguments[0] not in choices):
        raise StepFailed(f"use {usage}")
    return arguments


async def accessible_name(locator):
    """The accessible name of locator's element, from the first line of its snapshot, such as
    - button "Reply all", or - 'link "Next month''s pick"': where the line needs YAML's quotes."""
    line = (await locator.aria_snapshot()).splitlines()[0].removeprefix("- ").removesuffix(":")
    if line.startswith("'") and line.endswith("'"):
        line = line[1:-1].replace("''", "'")
    quoted = re.match(r'\S+ ("(?:[^"\\]|\\.)*")', line)
    return json.loads(quoted.group(1)) if quoted else ""


def screen_changes(before, after):
    """The lines that changed from before to after, as unified-diff lines without headers."""
    diff = list(difflib.unified_diff(before.splitlines(), after.splitlines(), lineterm="", n=0))
    changed = [line for line in diff[2:] if not line.startswith("@@")]
    if not changed:
        return ["(no change)"]
    if len(changed) > MOST_CHANGED_LINES:
        more = len(changed) - MOST_CHANGED_LINES
        return changed[:MOST_CHANGED_LINES] + [f"… {more} more changed lines; look shows the whole screen"]
    return changed


def short_url(url):
    """url's path and query for the app's own requests; the whole url for others."""
    parts = urllib.parse.urlsplit(url)
    if f"{parts.scheme}://{parts.netloc}" != APP_ORIGIN:
        return url
    return parts.path + (f"?{parts.query}" if parts.query else "")


def playwright_problem(error):
    """Playwright's message without its call log, but with the reason the log gives for the last
    retry, such as an element that intercepts pointer events."""
    head, _, log = error.message.partition("Call log:")
    logged = [line.strip(" -") for line in log.splitlines() if line.strip(" -")]
    retries = [index for index, line in enumerate(logged) if line.startswith("retrying")]
    if retries and retries[-1] > 0:
        return f"{head.strip()}; {logged[retries[-1] - 1]}"
    return head.strip()


async def run_daemon(device):
    async with async_playwright() as playwright:
        # From its compilation cache, V8 gives a reloaded page the scripts it compiled before, and
        # then reports their functions without block coverage.
        browser = await playwright.chromium.launch(args=["--js-flags=--no-compilation-cache"])
        context = await browser.new_context(**DEVICES[device])
        context.set_default_timeout(ACTION_TIMEOUT)
        page = await context.new_page()
        cdp = await context.new_cdp_session(page)
        session = Session(page, cdp, touch=DEVICES[device].get("has_touch", False))
        await session.open_app()
        if os.path.exists(SOCKET):
            os.remove(SOCKET)
        server = await asyncio.start_unix_server(session.handle_connection, path=SOCKET)
        print(f"Exploring {support.APP_URL} on a {device}; listening on {SOCKET}.", flush=True)
        async with server:
            await server.serve_forever()


def serve(device, config):
    os.makedirs(FILES_FOLDER, exist_ok=True)
    for name, content in files_to_choose().items():
        with open(os.path.join(FILES_FOLDER, name), "wb") as file:
            file.write(content)
    server = e2e_inside.start_dev_server(config)
    try:
        e2e_inside.wait_until_answering(server, log=f"{OUTPUT_ON_HOST}/serve.log")
        asyncio.run(run_daemon(device))
    finally:
        server.terminate()
        server.wait()


def ask_daemon(request):
    """Sends request to the daemon and returns its response; exits with UNREACHABLE if none comes."""
    chunks = []
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(DAEMON_ANSWER_SECONDS)
        try:
            connection.connect(SOCKET)
            connection.sendall(json.dumps(request).encode())
            connection.shutdown(socket.SHUT_WR)
            while chunk := connection.recv(65536):
                chunks.append(chunk)
        except TimeoutError:
            print(f"The explorer's daemon didn't answer within {DAEMON_ANSWER_SECONDS} seconds.", file=sys.stderr)
            sys.exit(UNREACHABLE)
        except OSError as error:
            print(f"The explorer's daemon didn't answer at {SOCKET}: {error}", file=sys.stderr)
            sys.exit(UNREACHABLE)
    if not chunks:
        print("The explorer's daemon stopped before it answered.", file=sys.stderr)
        sys.exit(UNREACHABLE)
    return json.loads(b"".join(chunks))


def main():
    command, arguments = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else (None, [])
    if command == "serve":
        parser = argparse.ArgumentParser(prog="inside.py serve", allow_abbrev=False)
        parser.add_argument("--device", choices=DEVICES, required=True)
        parser.add_argument("--config", required=True)
        options = parser.parse_args(arguments)
        serve(options.device, options.config)
        return
    if command == "do":
        response = ask_daemon({"command": "do", "step": arguments})
    elif command in ("opening", "coverage", "finish") and not arguments:
        response = ask_daemon({"command": command})
    else:
        sys.exit(__doc__)
    print(response["text"], end="")
    sys.exit(0 if response["ok"] else 1)


if __name__ == "__main__":
    main()
