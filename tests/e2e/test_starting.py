"""The page starting: its frame, its stylesheets and the screen for a config.json it can't use."""

import re

from playwright.sync_api import expect

import support


class StartingTests(support.PageTestCase):
    def test_the_page_shows_the_frame_with_the_connected_accounts_name(self):
        support.open_app(self.page)

        expect(self.page.locator(".mm-title")).to_have_text("modestmail")
        expect(self.page.locator(".mm-account")).to_have_text(support.USER)
        expect(self.page.locator(".mm-list-pane")).to_be_visible()
        expect(self.page.locator(".mm-reader")).to_be_visible()
        self.assertEqual(self.page_errors, [])

    def test_the_layout_stylesheet_and_the_default_theme_load_in_that_order(self):
        support.open_app(self.page)

        hrefs = support.loaded_stylesheets(self.page)
        self.assertEqual(len(hrefs), 2)
        self.assertTrue(hrefs[0].endswith("core/core.css"), hrefs)
        self.assertTrue(hrefs[1].endswith("themes/default.css"), hrefs)
        expect(self.page.locator(".mm-header")).to_have_css("border-bottom-width", "4px")

    def test_a_broken_config_json_shows_the_cant_start_screen_in_the_default_theme(self):
        self.page.route(
            "**/config.json",
            lambda route: route.fulfill(status=200, content_type="application/json", body='{"themes": "themes/default.css"}'),
        )
        self.page.goto(support.APP_URL)

        expect(self.page.locator(".mm-screen h1")).to_have_text("modestmail can't start")
        expect(self.page.locator(".mm-screen p")).to_contain_text('"themes"')
        self.assertTrue(any(href.endswith("themes/default.css") for href in support.loaded_stylesheets(self.page)))
        expect(self.page.locator(".mm-screen")).not_to_have_css("padding-top", "0px")
        expect(self.page.locator(".mm-app")).to_have_count(0)


class NarrowScreenTests(support.PageTestCase):
    context_options = {"viewport": {"width": 390, "height": 800}}

    def test_a_narrow_screen_shows_the_list_pane_alone(self):
        support.open_app(self.page)

        expect(self.page.locator(".mm-list-pane")).to_be_visible()
        expect(self.page.locator(".mm-reader")).to_have_css("display", "none")
