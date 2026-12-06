"""Runs in the test container: the dev server in front of the test Stalwart, then the tests.

    python3 tests/e2e/inside.py [unittest arguments...]

With no arguments, it runs every tests/e2e/test_*.py. The dev server's log goes to
/output/serve.log.
"""

import os
import subprocess
import sys
import time
import unittest
import urllib.error
import urllib.request

import support

E2E = os.path.dirname(os.path.abspath(__file__))
REPOSITORY = os.path.dirname(os.path.dirname(E2E))
LOCAL_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class ScreenshotRunner(unittest.TextTestRunner):
    """The text runner, with failures photographed; unittest's options such as -q and --failfast apply."""

    resultclass = support.ScreenshotOnFailure


def start_dev_server(config="tests/e2e/config.json"):
    command = [
        sys.executable, "dev/serve.py",
        "--port", "8000",
        "--stalwart", os.environ["MODESTMAIL_STALWART"],
        "--config", config,
    ]
    with open(os.path.join(support.OUTPUT, "serve.log"), "w") as log:
        return subprocess.Popen(command, cwd=REPOSITORY, stdout=log, stderr=subprocess.STDOUT)


def wait_until_answering(server, timeout=30, log="tests/e2e/output/serve.log"):
    deadline = time.monotonic() + timeout
    while True:
        try:
            with LOCAL_HTTP.open(support.APP_URL + "config.json", timeout=5):
                return
        except (urllib.error.URLError, ConnectionError):
            if server.poll() is not None:
                sys.exit(f"The dev server stopped; see {log}.")
            if time.monotonic() > deadline:
                sys.exit(f"The dev server didn't answer at {support.APP_URL} within {timeout} seconds.")
            time.sleep(0.2)


def run_tests(arguments):
    argv = ["inside.py", *arguments] if arguments else ["inside.py", "discover", "--pattern", "test_*.py"]
    # Discovery, and options such as -k given without test names, start from the current directory.
    os.chdir(E2E)
    program = unittest.main(module=None, argv=argv, testRunner=ScreenshotRunner, verbosity=2, exit=False)
    return program.result.wasSuccessful()


def main():
    server = start_dev_server()
    try:
        wait_until_answering(server)
        passed = run_tests(sys.argv[1:])
    finally:
        support.stop_browsers()
        server.terminate()
        server.wait()
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
