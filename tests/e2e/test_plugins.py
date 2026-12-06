"""Plugins: the page starting the plugins config.json lists, and the notices naming those that don't start."""

import json
import re

from playwright.sync_api import expect

import support

# Records, in window, when it's imported and what its setup is given.
RECORDER = """
(window.imported ??= []).push(new URL(import.meta.url).pathname);

export default function (modestmail, options) {
  (window.started ??= []).push({
    plugin: new URL(import.meta.url).pathname,
    username: modestmail.account.username,
    options,
  });
}
"""

# Records what the page shows when its setup starts, then waits until the test calls
# window.finishSetup().
WAITS_FOR_THE_TEST = """
export default async function () {
  window.itemsAtSetup = document.querySelectorAll(".mm-item").length;
  await new Promise((resolve) => {
    window.finishSetup = resolve;
  });
}
"""

NO_DEFAULT_EXPORT = "export function setUp() {}"

SETS_A_PROPERTY = """
export default function (modestmail) {
  modestmail.addedByFirst = true;
  modestmail.account.addedByFirst = true;
}
"""

LOOKS_FOR_THE_PROPERTY = """
export default function (modestmail) {
  window.secondSees = {
    onItsObject: "addedByFirst" in modestmail,
    onItsAccount: "addedByFirst" in modestmail.account,
    username: modestmail.account.username,
  };
}
"""


def throwing(message):
    """A plugin whose setup throws an Error with this message."""
    return f"export default function () {{ throw new Error({json.dumps(message)}); }}"


def failing_plugins(count):
    """The config entries and modules of count plugins that throw, named problem-1.js and so on."""
    names = [f"problem-{number}.js" for number in range(1, count + 1)]
    return [f"plugins/{name}" for name in names], {name: throwing(f"Problem {name}.") for name in names}


def assert_over_the_panes_top_right_corner(test, notice):
    """The notice is at the right of the panes' top, below the header, and the panes keep the
    window's height below the header."""
    width = test.page.viewport_size["width"]
    height = test.page.viewport_size["height"]
    header = test.page.locator(".mm-header").bounding_box()
    main = test.page.locator(".mm-main").bounding_box()
    box = notice.bounding_box()
    header_bottom = header["y"] + header["height"]
    test.assertGreaterEqual(box["y"], header_bottom)
    test.assertLess(box["y"], header_bottom + 40)
    test.assertLessEqual(box["x"] + box["width"], width)
    test.assertGreater(box["x"] + box["width"], width - 40)
    test.assertAlmostEqual(main["y"], header_bottom, delta=0.5)
    test.assertAlmostEqual(main["y"] + main["height"], height, delta=0.5)


class PluginPageTestCase(support.PageTestCase):
    def serve(self, plugins, modules, hold=()):
        """Answers config.json with these plugins, and /plugins/<name> with modules[name], or 404.

        The requests for names in hold aren't answered: they wait in self.held as (route, body).
        """
        config = json.dumps({"plugins": plugins})
        self.page.route(
            "**/config.json",
            lambda route: route.fulfill(status=200, content_type="application/json", body=config),
        )
        self.held = []

        def answer_plugin(route):
            name = route.request.url.split("/plugins/", 1)[1]
            if name in hold:
                self.held.append((route, modules[name]))
            elif name in modules:
                route.fulfill(status=200, content_type="text/javascript", body=modules[name])
            else:
                route.fulfill(status=404, content_type="text/plain", body="Not found")

        self.page.route("**/plugins/**", answer_plugin)

    def started(self):
        """What each RECORDER plugin's setup was given, in the order the setups ran."""
        return self.page.evaluate("window.started ?? []")


class PluginTests(PluginPageTestCase):
    def test_a_plugin_starts_with_the_account_and_its_options(self):
        options = {"greeting": "Hello", "times": 2, "mailboxes": ["Receipts"]}
        self.serve([{"module": "plugins/hello.js", "options": options}], {"hello.js": RECORDER})
        support.open_inbox(self.page)

        self.assertEqual(self.started(), [{"plugin": "/plugins/hello.js", "username": "alice@example.test", "options": options}])
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_each_plugin_gets_an_api_object_of_its_own(self):
        self.serve(
            ["plugins/first.js", "plugins/second.js"],
            {"first.js": SETS_A_PROPERTY, "second.js": LOOKS_FOR_THE_PROPERTY},
        )
        support.open_inbox(self.page)

        self.assertEqual(
            self.page.evaluate("window.secondSees"),
            {"onItsObject": False, "onItsAccount": False, "username": "alice@example.test"},
        )
        expect(self.page.locator(".mm-notice")).to_have_count(0)
        self.assertEqual(self.page_errors, [])

    def test_plugins_start_in_the_order_config_lists_them(self):
        self.serve(
            ["plugins/first.js", "plugins/second.js"],
            {"first.js": RECORDER, "second.js": RECORDER},
            hold={"first.js"},
        )
        self.page.goto(support.APP_URL)
        self.page.wait_for_function("() => window.imported?.includes('/plugins/second.js')")
        self.assertEqual(len(self.held), 1)
        route, body = self.held[0]
        route.fulfill(status=200, content_type="text/javascript", body=body)
        self.page.locator(".mm-item").first.wait_for()

        self.assertEqual(self.page.evaluate("window.imported"), ["/plugins/second.js", "/plugins/first.js"])
        self.assertEqual([setup["plugin"] for setup in self.started()], ["/plugins/first.js", "/plugins/second.js"])
        self.assertEqual(self.page_errors, [])

    def test_plugins_start_before_the_inbox_is_drawn(self):
        posts = []

        def record_post(request):
            if request.method == "POST":
                posts.append(request.url)

        self.page.on("request", record_post)
        self.serve(["plugins/waits.js"], {"waits.js": WAITS_FOR_THE_TEST})
        self.page.goto(support.APP_URL)
        self.page.wait_for_function("() => typeof window.finishSetup === 'function'")
        self.page.wait_for_timeout(500)

        self.assertEqual(self.page.evaluate("window.itemsAtSetup"), 0)
        expect(self.page.locator(".mm-account")).to_have_text(support.USER)
        expect(self.page.locator(".mm-list-pane > *")).to_have_count(0)
        self.assertEqual(posts, [])

        self.page.evaluate("window.finishSetup()")
        expect(self.page.locator(".mm-item")).to_have_count(len(support.inbox_rows()))
        self.assertEqual(self.page_errors, [])

    def test_a_missing_plugin_is_named_in_a_notice(self):
        self.serve(["plugins/missing.js", "plugins/after.js"], {"after.js": RECORDER})
        support.open_inbox(self.page)

        notice = self.page.locator(".mm-notice")
        expect(notice).to_have_count(1)
        expect(notice).to_have_attribute("role", "alert")
        expect(notice.locator(".mm-notice-text")).to_have_text(
            re.compile(r"^The plugin plugins/missing\.js didn't start: \S")
        )
        expect(self.page.locator(".mm-item")).to_have_count(len(support.inbox_rows()))
        self.assertEqual([setup["plugin"] for setup in self.started()], ["/plugins/after.js"])
        self.assertEqual(self.page_errors, [])

    def test_a_failure_shows_while_a_later_plugin_is_still_starting(self):
        self.serve(["plugins/missing.js", "plugins/waits.js"], {"waits.js": WAITS_FOR_THE_TEST})
        self.page.goto(support.APP_URL)
        self.page.wait_for_function("() => typeof window.finishSetup === 'function'")

        expect(self.page.locator(".mm-notice-text")).to_have_text(
            re.compile(r"^The plugin plugins/missing\.js didn't start: \S")
        )
        expect(self.page.locator(".mm-item")).to_have_count(0)

        self.page.evaluate("window.finishSetup()")
        expect(self.page.locator(".mm-item")).to_have_count(len(support.inbox_rows()))
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_that_throws_is_named_in_a_notice(self):
        self.serve(["plugins/throws.js"], {"throws.js": throwing("No greeting configured.")})
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text(
            "The plugin plugins/throws.js didn't start: No greeting configured."
        )
        self.assertEqual(self.page_errors, [])

    def test_a_plugin_without_a_default_function_is_named_in_a_notice(self):
        self.serve(["plugins/no-default.js"], {"no-default.js": NO_DEFAULT_EXPORT})
        support.open_inbox(self.page)

        expect(self.page.locator(".mm-notice-text")).to_have_text(
            "The plugin plugins/no-default.js didn't start: it doesn't export a function as its default"
        )
        self.assertEqual(self.page_errors, [])

    def test_dismissing_a_notice_removes_it(self):
        self.serve(
            ["plugins/first.js", "plugins/second.js"],
            {"first.js": throwing("First problem."), "second.js": throwing("Second problem.")},
        )
        support.open_inbox(self.page)

        notices = self.page.locator(".mm-notice")
        expect(notices.locator(".mm-notice-text")).to_have_text([
            "The plugin plugins/first.js didn't start: First problem.",
            "The plugin plugins/second.js didn't start: Second problem.",
        ])
        self.assertLess(notices.nth(0).bounding_box()["y"], notices.nth(1).bounding_box()["y"])
        expect(self.page.locator(".mm-notices")).to_be_visible()

        notices.nth(0).get_by_role("button", name="Dismiss").focus()
        self.page.keyboard.press("Enter")

        expect(notices.locator(".mm-notice-text")).to_have_text(["The plugin plugins/second.js didn't start: Second problem."])
        expect(notices.locator(".mm-notice-dismiss")).to_be_focused()

        notices.locator(".mm-notice-dismiss").click()

        expect(notices).to_have_count(0)
        expect(self.page.locator(".mm-notices")).to_be_hidden()
        self.assertTrue(self.page.evaluate("document.activeElement === document.body"))
        self.assertEqual(self.page_errors, [])

    def test_dismissing_a_notice_moves_focus_to_the_next_notice(self):
        plugins, modules = failing_plugins(3)
        self.serve(plugins, modules)
        support.open_inbox(self.page)

        notices = self.page.locator(".mm-notice")
        expect(notices).to_have_count(3)
        notices.nth(1).locator(".mm-notice-dismiss").focus()
        self.page.keyboard.press("Enter")

        expect(notices.locator(".mm-notice-text")).to_have_text([
            "The plugin plugins/problem-1.js didn't start: Problem problem-1.js.",
            "The plugin plugins/problem-3.js didn't start: Problem problem-3.js.",
        ])
        expect(notices.nth(1).locator(".mm-notice-dismiss")).to_be_focused()

        self.page.keyboard.press("Enter")

        expect(notices.locator(".mm-notice-text")).to_have_text([
            "The plugin plugins/problem-1.js didn't start: Problem problem-1.js.",
        ])
        self.assertTrue(self.page.evaluate("document.activeElement === document.body"))
        self.assertEqual(self.page_errors, [])

    def test_a_notice_sits_over_the_panes_top_right_corner(self):
        self.serve(["plugins/throws.js"], {"throws.js": throwing("Something broke.")})
        support.open_inbox(self.page)

        notice = self.page.locator(".mm-notice")
        expect(notice).to_be_visible()
        assert_over_the_panes_top_right_corner(self, notice)
        self.assertEqual(self.page_errors, [])

    def test_clicks_beside_a_notice_reach_the_pane_under_it(self):
        self.serve(["plugins/throws.js"], {"throws.js": throwing("Something broke.")})
        support.open_inbox(self.page)

        notice = self.page.locator(".mm-notice").bounding_box()
        area = self.page.locator(".mm-notices").bounding_box()
        x = notice["x"] - 4
        y = notice["y"] + notice["height"] / 2
        self.assertGreaterEqual(x, area["x"])
        hit = self.page.evaluate(
            "([x, y]) => { const hit = document.elementFromPoint(x, y); "
            "return { inNotices: hit.closest('.mm-notices') !== null, inReader: hit.closest('.mm-reader') !== null }; }",
            [x, y],
        )
        self.assertEqual(hit, {"inNotices": False, "inReader": True})
        self.assertEqual(self.page_errors, [])

    def test_plugins_with_the_wrong_type_stop_the_page_naming_the_key(self):
        self.serve("plugins/hello.js", {"hello.js": RECORDER})
        self.page.goto(support.APP_URL)

        expect(self.page.locator(".mm-screen h1")).to_have_text("modestmail can't start")
        expect(self.page.locator(".mm-screen p")).to_contain_text('"plugins"')
        expect(self.page.locator(".mm-app")).to_have_count(0)
        expect(self.page.locator(".mm-notices")).to_have_count(0)
        self.assertEqual(self.started(), [])
        self.assertEqual(self.page_errors, [])


class NarrowPluginTests(PluginPageTestCase):
    viewport = {"width": 390, "height": 760}
    context_options = {"viewport": viewport}

    def test_a_notice_fits_a_narrow_screen(self):
        unbroken = "averyverylongsettingname" * 4
        self.serve(["plugins/throws.js"], {"throws.js": throwing(f"There is no setting called {unbroken}.")})
        support.open_inbox(self.page)

        notice = self.page.locator(".mm-notice")
        expect(notice).to_be_visible()
        box = notice.bounding_box()
        self.assertGreaterEqual(box["x"], 0)
        self.assertGreaterEqual(box["y"], 0)
        self.assertLessEqual(box["x"] + box["width"], self.viewport["width"])
        self.assertLessEqual(box["y"] + box["height"], self.viewport["height"])
        button = notice.locator(".mm-notice-dismiss").bounding_box()
        self.assertLessEqual(button["x"] + button["width"], box["x"] + box["width"])
        self.assertEqual(self.page_errors, [])

    def test_a_notice_sits_over_the_panes_top_right_corner_and_leaves_show_more_uncovered(self):
        def small_pages(name, arguments):
            if name == "Email/query":
                arguments["limit"] //= 10

        support.change_jmap_requests(self.page, small_pages)
        long_message = (
            "Couldn't fetch https://plugins.example.test/greetings/morning.json: the server answered "
            "503 Service Unavailable, so there are no greetings to show until it answers again. "
            "Try again later, or list another source of greetings in this plugin's options."
        )
        self.serve(["plugins/throws.js"], {"throws.js": throwing(long_message)})
        support.open_inbox(self.page)

        notice = self.page.locator(".mm-notice")
        expect(notice).to_have_count(1)
        assert_over_the_panes_top_right_corner(self, notice)
        self.page.locator(".mm-list-pane").evaluate("pane => { pane.scrollTop = pane.scrollHeight; }")
        more = self.page.locator(".mm-more")
        more_box = more.bounding_box()
        at_its_centre = self.page.evaluate(
            "([x, y]) => document.elementFromPoint(x, y).closest('.mm-more') !== null",
            [more_box["x"] + more_box["width"] / 2, more_box["y"] + more_box["height"] / 2],
        )
        self.assertTrue(at_its_centre)

        more.click()
        expect(self.page.locator(".mm-item")).to_have_count(10)
        self.assertEqual(self.page_errors, [])

    def test_many_notices_scroll_within_the_panes_and_leave_the_header_uncovered(self):
        plugins, modules = failing_plugins(8)
        self.serve(plugins, modules)
        support.open_inbox(self.page)

        notices = self.page.locator(".mm-notice")
        expect(notices).to_have_count(8)
        area = self.page.locator(".mm-notices")
        area_box = area.bounding_box()
        main_box = self.page.locator(".mm-main").bounding_box()
        header_box = self.page.locator(".mm-header").bounding_box()
        self.assertGreaterEqual(area_box["y"], header_box["y"] + header_box["height"])
        self.assertLessEqual(area_box["y"] + area_box["height"], main_box["y"] + main_box["height"] + 0.5)

        first = notices.first.bounding_box()
        self.page.mouse.move(first["x"] + first["width"] / 2, first["y"] + first["height"] / 2)
        self.page.mouse.wheel(0, 2000)
        expect(notices.last).to_be_in_viewport()
        self.assertGreater(area.evaluate("area => area.scrollTop"), 0)
        expect(self.page.locator(".mm-commands")).to_be_in_viewport()
        self.assertEqual(self.page_errors, [])
