"""Tests for coverage.py, with readings shaped as Chromium's Profiler.takePreciseCoverage gives them.

    python3 -m unittest discover -s tests/explore -p 'test_*.py'
"""

import asyncio
import os
import tempfile
import unittest

import coverage
from coverage import COVERED, NEVER_RAN, NOT_CODE, PARTLY_COVERED, RAN, UNCOVERED

ORIGIN = "http://127.0.0.1:8000"

SOURCE = (
    "function used(a) {\n"
    "  if (a) {\n"
    "    a += 1;\n"
    "\n"
    "    return a;\n"
    "  }\n"
    "  return 2;\n"
    "}\n"
    "function unused() {\n"
    "  return 3;\n"
    "}\n"
    "const later = () => 4;\n"
    "used(0);\n"
)

NESTED = (
    "function check(items) {\n"
    "  if (items === null) {\n"
    "    if (!items.every((item) => item.ok)) {\n"
    "      throw new Error(\"bad\");\n"
    "    }\n"
    "    items.forEach((item) => {\n"
    "      item.seen = true;\n"
    "    });\n"
    "  }\n"
    "  return items;\n"
    "}\n"
    "check([]);\n"
)


def reading(*scripts):
    return {"result": list(scripts), "timestamp": 1.0}


def script(url, *functions):
    return {"scriptId": "1", "url": url, "functions": list(functions)}


def function(name, *ranges):
    return {
        "functionName": name,
        "ranges": [{"startOffset": start, "endOffset": end, "count": count} for start, end, count in ranges],
        "isBlockCoverage": True,
    }


def around(source, text, count):
    """The range of text, the first time it appears in source, with count."""
    start = source.index(text)
    return start, start + len(text), count


def reading_of_source():
    """One reading of SOURCE in which used(0) ran and its if block, unused and later didn't."""
    used = "function used(a) {\n  if (a) {\n    a += 1;\n\n    return a;\n  }\n  return 2;\n}"
    return reading(
        script(
            ORIGIN + "/core/a.js",
            function("", (0, len(SOURCE), 1)),
            function("used", around(SOURCE, used, 1), around(SOURCE, "{\n    a += 1;\n\n    return a;\n  }", 0)),
            function("unused", around(SOURCE, "function unused() {\n  return 3;\n}", 0)),
            function("", around(SOURCE, "() => 4", 0)),
        )
    )


def merged(*readings, sources):
    accumulator, functions = {}, {}
    for one_reading in readings:
        coverage.merge(accumulator, one_reading, sources, functions, ORIGIN)
    return accumulator, functions


class MergingReadings(unittest.TestCase):
    def test_an_inner_range_counts_over_the_ranges_around_it(self):
        sources = {"web/core/a.js": "0123456789ab"}
        # Out of order, as nothing promises the order of a reading's functions.
        inner = function("inner", (4, 6, 5))
        outer = function("outer", (0, 10, 1), (2, 8, 0))
        accumulator, _ = merged(reading(script(ORIGIN + "/core/a.js", inner, outer)), sources=sources)
        self.assertEqual(
            list(accumulator["web/core/a.js"]),
            [RAN, RAN, NEVER_RAN, NEVER_RAN, RAN, RAN, NEVER_RAN, NEVER_RAN, RAN, RAN, NOT_CODE, NOT_CODE],
        )

    def test_a_character_ran_if_it_ran_in_any_reading(self):
        sources = {"web/core/a.js": "0123456789"}
        first = reading(script(ORIGIN + "/core/a.js", function("", (0, 10, 1), (5, 10, 0))))
        second = reading(script(ORIGIN + "/core/a.js", function("", (0, 10, 0)), function("late", (5, 8, 2))))
        accumulator, _ = merged(first, second, sources=sources)
        self.assertEqual(list(accumulator["web/core/a.js"]), [RAN] * 8 + [NEVER_RAN] * 2)

    def test_only_the_apps_own_scripts_outside_vendor_count(self):
        sources = {"web/core/a.js": "x();\n", "web/vendor/purify.es.mjs": "y();\n"}
        ran = function("", (0, 5, 1))
        accumulator, functions = merged(
            reading(
                script(ORIGIN + "/core/a.js", function("", (0, 5, 0))),
                script(ORIGIN + "/vendor/purify.es.mjs", ran),
                script("https://cdn.example.com/core/a.js", ran),
                script(ORIGIN + "/core/../../etc/passwd", ran),
                script("", ran),
            ),
            sources=sources,
        )
        self.assertEqual(accumulator, {"web/core/a.js": bytearray([NEVER_RAN] * 5)})
        self.assertEqual(list(functions), ["web/core/a.js"])

    def test_one_file_loaded_under_two_addresses_merges_into_one_path(self):
        sources = {"web/core/a.js": "0123456789"}
        accumulator, functions = merged(
            reading(
                script(ORIGIN + "/core/a.js?v=2", function("", (0, 10, 1), (5, 10, 0))),
                script(ORIGIN + "/./core/a.js", function("", (0, 10, 0)), function("late", (5, 8, 1))),
            ),
            sources=sources,
        )
        self.assertEqual(accumulator, {"web/core/a.js": bytearray([RAN] * 8 + [NEVER_RAN] * 2)})
        self.assertEqual(functions, {"web/core/a.js": {(0, 10): "(anonymous)", (5, 8): "late"}})


class ClassifyingLines(unittest.TestCase):
    def test_lines_are_covered_partly_covered_or_uncovered_and_blank_lines_do_not_count(self):
        source = "a();\n\n   \nif (x) { y(); }\nz();\n"
        whole = function(
            "",
            (0, len(source), 1),
            around(source, "\n   \n", 0),
            around(source, "{ y(); }", 0),
            around(source, "z();", 0),
        )
        accumulator, _ = merged(reading(script(ORIGIN + "/core/a.js", whole)), sources={"web/core/a.js": source})
        self.assertEqual(
            coverage.line_states(source, accumulator["web/core/a.js"]),
            {1: COVERED, 4: PARTLY_COVERED, 5: UNCOVERED},
        )

    def test_offsets_count_utf16_code_units(self):
        source = "// \U0001F600\nx();\ny();\n"
        # The emoji is two UTF-16 code units, so y(); starts at 11, though it is source[10].
        whole = function("", (0, 16, 1), (11, 15, 0))
        accumulator, _ = merged(reading(script(ORIGIN + "/core/a.js", whole)), sources={"web/core/a.js": source})
        self.assertEqual(
            coverage.line_states(source, accumulator["web/core/a.js"]),
            {1: COVERED, 2: COVERED, 3: UNCOVERED},
        )

    def test_a_source_with_a_byte_order_mark_and_crlf_line_endings_lines_up_with_v8s_offsets(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "a.js")
            with open(path, "wb") as file:
                file.write(b"\xef\xbb\xbfa();\r\nb();\r\n")
            source = coverage.read_source(path)
        self.assertEqual(source, "a();\r\nb();\r\n")
        # V8 counts the source without the byte order mark and with each \r, so b(); is at 6 to 10.
        whole = function("", (0, 12, 1), (6, 10, 0))
        accumulator, _ = merged(reading(script(ORIGIN + "/core/a.js", whole)), sources={"web/core/a.js": source})
        self.assertEqual(coverage.line_states(source, accumulator["web/core/a.js"]), {1: COVERED, 2: UNCOVERED})


class FindingWhatNeverRan(unittest.TestCase):
    def test_functions_that_never_ran_and_blocks_that_never_ran_inside_functions_that_did(self):
        accumulator, functions = merged(reading_of_source(), sources={"web/core/a.js": SOURCE})
        summary = coverage.summarize_file(SOURCE, accumulator["web/core/a.js"], functions["web/core/a.js"])
        self.assertEqual(
            summary["functions_never_ran"],
            [
                {"name": "unused", "first_line": 9, "last_line": 11},
                {"name": "(anonymous)", "first_line": 12, "last_line": 12},
            ],
        )
        # Line 4 is blank, so lines 3 to 6 are one block.
        self.assertEqual(summary["blocks_never_ran"], [[3, 6]])
        self.assertEqual(summary["covered"], [1, 7, 8, 13])
        self.assertEqual(summary["partly_covered"], [2, 12])
        self.assertEqual(summary["uncovered"], [3, 5, 6, 9, 10, 11])

    def test_a_block_keeps_the_lines_it_shares_with_a_nested_function_that_never_ran_but_not_that_functions_own(self):
        check = NESTED[: NESTED.index("check([]);")].rstrip("\n")
        branch_start = NESTED.index("{\n    if (!items")
        branch_end = NESTED.index("  }\n  return items;") + len("  }")
        accumulator, functions = merged(
            reading(
                script(
                    ORIGIN + "/core/a.js",
                    function("", (0, len(NESTED), 1)),
                    function("check", around(NESTED, check, 1), (branch_start, branch_end, 0)),
                    function("", around(NESTED, "(item) => item.ok", 0)),
                    function("", around(NESTED, "(item) => {\n      item.seen = true;\n    }", 0)),
                )
            ),
            sources={"web/core/a.js": NESTED},
        )
        summary = coverage.summarize_file(NESTED, accumulator["web/core/a.js"], functions["web/core/a.js"])
        self.assertEqual(
            summary["functions_never_ran"],
            [
                {"name": "(anonymous)", "first_line": 3, "last_line": 3},
                {"name": "(anonymous)", "first_line": 6, "last_line": 8},
            ],
        )
        # Lines 3, 6 and 8 hold code of check's branch as well as a callback's; line 7 holds only
        # the second callback's.
        self.assertEqual(summary["blocks_never_ran"], [[3, 6], [8, 9]])


class Reporting(unittest.TestCase):
    def test_the_report_has_a_block_per_file_by_path_then_the_total(self):
        other = "x();\ny();\n"
        sources = {"web/core/a.js": SOURCE, "web/core/b.js": other}
        accumulator, functions = merged(
            reading(script(ORIGIN + "/core/b.js", function("", (0, len(other), 1)))),
            reading_of_source(),
            sources=sources,
        )
        self.assertEqual(
            coverage.report(accumulator, sources, functions),
            "web/core/a.js: 33% of 12 lines (4 covered, 2 partly)\n"
            "  functions that never ran: unused (9–11), (anonymous) (12)\n"
            "  blocks that never ran: 3–6\n"
            "web/core/b.js: 100% of 2 lines (2 covered, 0 partly)\n"
            "Total: 42% of 14 lines\n",
        )

    def test_a_report_with_no_files_gives_a_total_of_none(self):
        self.assertEqual(coverage.report({}, {}, {}), "Total: 0% of 0 lines\n")

    def test_the_report_starts_by_saying_how_often_the_page_reloaded_or_left_on_its_own(self):
        self.assertEqual(
            coverage.report({}, {}, {}, self_navigations=2),
            "The page reloaded or left on its own 2 times; code that ran just before each isn't counted, "
            "so some of what is listed as never ran did run.\n"
            "Total: 0% of 0 lines\n",
        )
        self.assertTrue(coverage.report({}, {}, {}, self_navigations=1).startswith("The page reloaded or left on its own 1 time;"))


class Summarizing(unittest.TestCase):
    def test_each_file_gets_its_lines_by_state_and_what_never_ran_as_coverage_json_holds_them(self):
        sources = {"web/core/a.js": SOURCE}
        accumulator, functions = merged(reading_of_source(), sources=sources)
        self.assertEqual(
            coverage.summarize(accumulator, sources, functions),
            {
                "web/core/a.js": {
                    "counted": [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13],
                    "covered": [1, 7, 8, 13],
                    "partly_covered": [2, 12],
                    "uncovered": [3, 5, 6, 9, 10, 11],
                    "functions_never_ran": [
                        {"name": "unused", "first_line": 9, "last_line": 11},
                        {"name": "(anonymous)", "first_line": 12, "last_line": 12},
                    ],
                    "blocks_never_ran": [[3, 6]],
                },
            },
        )


class TakingReadings(unittest.TestCase):
    """Readings asked for through futures that the test answers when it chooses, as a page
    paused by a browser dialog answers late."""

    SOURCES = {"web/core/a.js": "0123456789"}

    def test_a_late_reading_is_merged_before_the_next_and_no_reading_is_asked_for_meanwhile(self):
        async def scenario():
            loop = asyncio.get_running_loop()
            answers = [loop.create_future(), loop.create_future()]
            asked = []

            def ask():
                asked.append(len(asked))
                return answers[asked[-1]]

            readings = coverage.Readings(ask, self.SOURCES.__getitem__, ORIGIN, timeout=0.01)
            with self.assertRaises(TimeoutError):
                await readings.take()
            with self.assertRaises(TimeoutError):
                await readings.take()
            self.assertEqual(len(asked), 1)
            answers[0].set_result(reading(script(ORIGIN + "/core/a.js", function("", (0, 10, 1), (5, 10, 0)))))
            answers[1].set_result(reading(script(ORIGIN + "/core/a.js", function("late", (5, 8, 2)))))
            await readings.take()
            self.assertEqual(len(asked), 2)
            self.assertIsNone(readings.pending)
            self.assertEqual(list(readings.accumulator["web/core/a.js"]), [RAN] * 8 + [NEVER_RAN] * 2)

        asyncio.run(scenario())

    def test_waiting_for_the_pending_reading_merges_it_without_asking_for_another(self):
        async def scenario():
            answer = asyncio.get_running_loop().create_future()
            asked = []

            def ask():
                asked.append(answer)
                return answer

            readings = coverage.Readings(ask, self.SOURCES.__getitem__, ORIGIN, timeout=0.01)
            with self.assertRaises(TimeoutError):
                await readings.take()
            answer.set_result(reading(script(ORIGIN + "/core/a.js", function("", (0, 10, 1)))))
            await readings.wait_for_pending()
            self.assertEqual(len(asked), 1)
            self.assertIsNone(readings.pending)
            self.assertEqual(list(readings.accumulator["web/core/a.js"]), [RAN] * 10)

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
