"""The lines of the app's JavaScript a session ran, from V8's block coverage as Chromium's
Profiler.takePreciseCoverage gives it, merged over every reading the session takes.

A session keeps two dicts, which merge fills in and summarize and report read:

- accumulator: repository path, such as web/core/main.js, to a bytearray with one state per
  UTF-16 code unit of the file: NOT_CODE, NEVER_RAN or RAN;
- functions: repository path to {(start offset, end offset): function name}, for every function
  a reading reported.

Readings keeps them, with the files' sources, and takes the readings.
"""

import asyncio
import bisect
import posixpath
import urllib.parse

NOT_CODE = 0
NEVER_RAN = 1
RAN = 2

COVERED = "covered"
PARTLY_COVERED = "partly covered"
UNCOVERED = "uncovered"


def repository_path(url, origin):
    """The repository path of the app's own script at url, such as web/core/main.js for
    origin + /core/main.js; None for a script from another origin or from web/vendor/."""
    parts = urllib.parse.urlsplit(url)
    if f"{parts.scheme}://{parts.netloc}" != origin:
        return None
    path = posixpath.normpath("web" + urllib.parse.unquote(parts.path))
    if not path.startswith("web/") or path.startswith("web/vendor/"):
        return None
    return path


def merge(accumulator, take_result, sources, functions, origin):
    """Adds one Profiler.takePreciseCoverage result to accumulator and functions.

    Only the app's own scripts count: those repository_path names whose source is in sources,
    which maps repository path to the file's text. A character ran if any reading counted it, and
    never ran if every reading that covered it counted 0.
    """
    for script in take_result["result"]:
        path = repository_path(script["url"], origin)
        if path not in sources:
            continue
        size = utf16_length(sources[path])
        characters = accumulator.setdefault(path, bytearray(size))
        for offset, count in enumerate(counts_in_reading(script["functions"], size)):
            if count is None:
                continue
            if count > 0:
                characters[offset] = RAN
            elif characters[offset] == NOT_CODE:
                characters[offset] = NEVER_RAN
        names = functions.setdefault(path, {})
        for function in script["functions"]:
            whole = function["ranges"][0]
            names[(whole["startOffset"], whole["endOffset"])] = function["functionName"] or "(anonymous)"


def counts_in_reading(script_functions, size):
    """Each code unit's count in one reading, or None where no range covers it.

    A function's first range is the whole function and its later ranges are blocks inside it.
    Ranges are painted from the outermost in, so the innermost range's count wins.
    """
    counts = [None] * size
    ranges = [block for function in script_functions for block in function["ranges"]]
    ranges.sort(key=lambda block: (block["startOffset"], -block["endOffset"]))
    for block in ranges:
        start = block["startOffset"]
        end = min(block["endOffset"], size)
        if start < end:
            counts[start:end] = [block["count"]] * (end - start)
    return counts


def utf16_length(text):
    # V8's offsets count UTF-16 code units, as JavaScript's string indexes do.
    return len(text.encode("utf-16-le")) // 2


def read_source(path):
    """A script's text as V8 counts it: without a byte order mark, which the browser drops, and with
    its line endings as they are."""
    with open(path, encoding="utf-8-sig", newline="") as file:
        return file.read()


def code_offsets_by_line(source):
    """Each line's number, from 1, with the UTF-16 offsets of its characters other than whitespace."""
    offset = 0
    for number, line in enumerate(source.split("\n"), start=1):
        offsets = []
        for character in line:
            if not character.isspace():
                offsets.append(offset)
            offset += utf16_length(character)
        offset += 1
        yield number, offsets


def state_at(characters, offset):
    return characters[offset] if offset < len(characters) else NOT_CODE


def line_states(source, characters):
    """Each line's state by line number from 1: COVERED, PARTLY_COVERED or UNCOVERED. Lines with no
    code outside whitespace are left out."""
    states = {}
    for number, offsets in code_offsets_by_line(source):
        found = {state_at(characters, offset) for offset in offsets}
        if RAN in found and NEVER_RAN in found:
            states[number] = PARTLY_COVERED
        elif RAN in found:
            states[number] = COVERED
        elif NEVER_RAN in found:
            states[number] = UNCOVERED
    return states


def line_starts(source):
    """The UTF-16 offset at which each line starts, first line first."""
    starts = [0]
    offset = 0
    for character in source:
        offset += utf16_length(character)
        if character == "\n":
            starts.append(offset)
    return starts


def innermost_functions(spans, size):
    """Each code unit's owner: the innermost of spans, as (start, end), that holds it, or None."""
    owners = [None] * size
    for start, end in sorted(spans, key=lambda span: (span[0], -span[1])):
        stop = min(end, size)
        if start < stop:
            owners[start:stop] = [(start, end)] * (stop - start)
    return owners


def summarize_file(source, characters, names):
    """One file's line numbers by state, and the functions and blocks that never ran.

    A block that never ran is a run of uncovered lines, blank lines aside, each holding code that
    never ran in a function that did. Lines that only hold the code of functions that never ran
    are left to the list of those functions.
    """
    states = line_states(source, characters)
    starts = line_starts(source)

    def line_of(offset):
        return bisect.bisect_right(starts, offset)

    functions_never_ran = []
    functions_that_ran = set()
    for (start, end), name in sorted(names.items()):
        if RAN in characters[start:end]:
            functions_that_ran.add((start, end))
        else:
            first_line, last_line = line_of(start), line_of(max(start, end - 1))
            functions_never_ran.append({"name": name, "first_line": first_line, "last_line": last_line})

    owners = innermost_functions(names, len(characters))
    block_lines = {
        number
        for number, offsets in code_offsets_by_line(source)
        if states.get(number) == UNCOVERED
        and any(
            state_at(characters, offset) == NEVER_RAN and owners[offset] in functions_that_ran
            for offset in offsets
        )
    }
    blocks_never_ran = []
    block = None
    for number in sorted(states):
        if number in block_lines:
            if block is None:
                block = [number, number]
                blocks_never_ran.append(block)
            block[1] = number
        else:
            block = None

    return {
        "counted": sorted(states),
        "covered": [number for number in sorted(states) if states[number] == COVERED],
        "partly_covered": [number for number in sorted(states) if states[number] == PARTLY_COVERED],
        "uncovered": [number for number in sorted(states) if states[number] == UNCOVERED],
        "functions_never_ran": functions_never_ran,
        "blocks_never_ran": blocks_never_ran,
    }


def summarize(accumulator, sources, functions):
    """Each file's summarize_file, by repository path, as coverage.json holds them."""
    return {
        path: summarize_file(sources[path], accumulator[path], functions.get(path, {}))
        for path in sorted(accumulator)
    }


def report(accumulator, sources, functions, self_navigations=0):
    """The coverage report: a block per file, sorted by path, then the total. When the page reloaded
    or left on its own, the report first says how often, as each time lost what ran before it."""
    lines = []
    if self_navigations:
        times = "1 time" if self_navigations == 1 else f"{self_navigations} times"
        lines.append(
            f"The page reloaded or left on its own {times}; code that ran just before each isn't counted, "
            "so some of what is listed as never ran did run."
        )
    total_counted = total_covered = 0
    for path, summary in summarize(accumulator, sources, functions).items():
        counted, covered = len(summary["counted"]), len(summary["covered"])
        total_counted += counted
        total_covered += covered
        lines.append(
            f"{path}: {percent(covered, counted)}% of {counted} lines "
            f"({covered} covered, {len(summary['partly_covered'])} partly)"
        )
        if summary["functions_never_ran"]:
            listed = ", ".join(
                f"{function['name']} ({span(function['first_line'], function['last_line'])})"
                for function in summary["functions_never_ran"]
            )
            lines.append(f"  functions that never ran: {listed}")
        if summary["blocks_never_ran"]:
            listed = ", ".join(span(first, last) for first, last in summary["blocks_never_ran"])
            lines.append(f"  blocks that never ran: {listed}")
    lines.append(f"Total: {percent(total_covered, total_counted)}% of {total_counted} lines")
    return "\n".join(lines) + "\n"


def percent(part, whole):
    return part * 100 // whole if whole else 0


def span(first, last):
    return str(first) if first == last else f"{first}–{last}"


class Readings:
    """The session's coverage so far, and the reading it is waiting for.

    take() asks for a reading with ask, a coroutine function that returns one, and waits up to
    timeout seconds for it. A reading that hasn't come by then is never withdrawn: Chromium would
    take it all the same once the page is free again, which resets V8's counts, and what had run
    would be lost. It stays pending instead, and is merged when it comes. Each reading is merged
    once, and no reading is asked for while one is pending.
    """

    def __init__(self, ask, read_source, origin, timeout):
        """read_source gives a repository path's source, as read_source() above reads it."""
        self.ask = ask
        self.read_source = read_source
        self.origin = origin
        self.timeout = timeout
        self.pending = None
        self.accumulator = {}
        self.functions = {}
        self.sources = {}

    async def take(self):
        """Takes a reading and merges it, after the pending one. Raises TimeoutError when the
        pending reading or the new one doesn't come in time."""
        await self.wait_for_pending()
        self.pending = asyncio.ensure_future(self.ask())
        await self.wait_for_pending()

    async def wait_for_pending(self):
        """Waits up to timeout seconds for the pending reading, if there is one, and merges it.
        Raises TimeoutError when it doesn't come in time."""
        if self.pending is None:
            return
        await asyncio.wait({self.pending}, timeout=self.timeout)
        if not self.pending.done():
            raise TimeoutError(f"no reading came within {self.timeout} seconds")
        reading, self.pending = self.pending, None
        self.merge(reading.result())

    def merge(self, reading):
        for script in reading["result"]:
            path = repository_path(script["url"], self.origin)
            if path is not None and path not in self.sources:
                try:
                    self.sources[path] = self.read_source(path)
                except OSError:
                    continue
        merge(self.accumulator, reading, self.sources, self.functions, self.origin)

    def report(self, self_navigations=0):
        return report(self.accumulator, self.sources, self.functions, self_navigations)

    def summary(self):
        return summarize(self.accumulator, self.sources, self.functions)
