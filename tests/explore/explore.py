#!/usr/bin/env python3
"""Uses the app the way a person does, one step at a time from the shell, in Chromium against a
Stalwart of its own, both in Docker; and measures how much of the app's JavaScript the session ran.

    python3 tests/explore/explore.py start [--device laptop|phone] [--config PATH]
    python3 tests/explore/explore.py do STEP...
    python3 tests/explore/explore.py coverage
    python3 tests/explore/explore.py stop

docs/exploring.md describes the steps and what each prints. Stalwart runs in container
modestmail-explore-stalwart on 127.0.0.1:28082, the browser in modestmail-explore-browser, both
on network modestmail-explore. Screenshots, the coverage report and the dev server's log go to
tests/explore/output/.
"""

import argparse
import os
import shutil
import subprocess
import sys
import time

EXPLORE = os.path.dirname(os.path.abspath(__file__))
REPOSITORY = os.path.dirname(os.path.dirname(EXPLORE))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))
sys.path.insert(0, os.path.join(REPOSITORY, "tests", "e2e"))

import run as e2e_run  # noqa: E402
import stalwart  # noqa: E402

NETWORK = "modestmail-explore"
STALWART_CONTAINER = "modestmail-explore-stalwart"
BROWSER_CONTAINER = "modestmail-explore-browser"
HOST_PORT = 28082
LOCAL_URL = f"http://127.0.0.1:{HOST_PORT}"
OUTPUT = os.path.join(EXPLORE, "output")
DEFAULT_CONFIG = "tests/e2e/config.json"
DAEMON_TIMEOUT_SECONDS = 60
EXEC_TIMEOUT_SECONDS = 90
# inside.py's exit status when no daemon answers.
UNREACHABLE = 3
START_HINT = "Start a session with: python3 tests/explore/explore.py start"


class SessionDidNotAnswer(RuntimeError):
    """inside.py, run in the browser container, didn't finish in time."""


def run_inside(*arguments, capture=False):
    """Runs tests/explore/inside.py in the browser container."""
    command = ["docker", "exec", BROWSER_CONTAINER, "python3", "tests/explore/inside.py", *arguments]
    try:
        return subprocess.run(command, capture_output=capture, text=True, timeout=EXEC_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        raise SessionDidNotAnswer(f"The session didn't answer within {EXEC_TIMEOUT_SECONDS} seconds.") from None


def session_is_running():
    return stalwart.container_state(BROWSER_CONTAINER) == "running"


def remove_session():
    stalwart.stop(BROWSER_CONTAINER)
    stalwart.stop(STALWART_CONTAINER)
    stalwart.docker("network", "rm", NETWORK, check=False)


def repository_relative(path):
    """path, which names a file in the repository, relative to the repository."""
    relative = os.path.relpath(os.path.abspath(path), REPOSITORY)
    if relative.startswith(os.pardir) or not os.path.isfile(os.path.join(REPOSITORY, relative)):
        sys.exit(f"Error: {path} isn't a file in the repository.")
    return relative


def start(device, config):
    config = repository_relative(config)
    e2e_run.build_image()
    remove_session()
    shutil.rmtree(OUTPUT, ignore_errors=True)
    os.makedirs(OUTPUT)
    print(f"Starting Stalwart in container {STALWART_CONTAINER}...", flush=True)
    stalwart.start(STALWART_CONTAINER, NETWORK, host_port=HOST_PORT)
    stalwart.wait_until_ready(LOCAL_URL)
    stalwart.bootstrap(LOCAL_URL)
    stalwart.seed(LOCAL_URL)
    print(f"Starting the browser in container {BROWSER_CONTAINER}...", flush=True)
    stalwart.docker(
        "run", "--detach", "--init",
        "--name", BROWSER_CONTAINER,
        "--network", NETWORK,
        "--volume", f"{REPOSITORY}:/work:ro",
        "--workdir", "/work",
        "--volume", f"{OUTPUT}:/output",
        "--env", "PYTHONDONTWRITEBYTECODE=1",
        "--env", f"MODESTMAIL_STALWART=http://{STALWART_CONTAINER}:{stalwart.CONTAINER_HTTP_PORT}",
        e2e_run.IMAGE,
        "python3", "tests/explore/inside.py", "serve", "--device", device, "--config", config,
    )
    print_opening()


def print_opening():
    """Waits until the daemon answers, then prints the observation it made as the page opened."""
    deadline = time.monotonic() + DAEMON_TIMEOUT_SECONDS
    while True:
        result = run_inside("opening", capture=True)
        if result.returncode == 0:
            print(result.stdout, end="")
            return
        if not session_is_running():
            logs = stalwart.docker("logs", "--tail", "30", BROWSER_CONTAINER, check=False)
            sys.exit(f"The browser container stopped. Its last lines:\n{logs.stdout}{logs.stderr}")
        if result.returncode != UNREACHABLE:
            sys.exit(f"The explorer failed:\n{result.stdout}{result.stderr}")
        if time.monotonic() > deadline:
            sys.exit(
                f"The explorer didn't answer within {DAEMON_TIMEOUT_SECONDS} seconds; "
                f"see docker logs {BROWSER_CONTAINER}."
            )
        time.sleep(0.5)


def ask(*arguments):
    """Runs an inside.py client command in the running session, and exits with its status."""
    if not session_is_running():
        sys.exit(f"No session is running. {START_HINT}")
    result = run_inside(*arguments)
    if result.returncode == UNREACHABLE:
        sys.exit(f"The session isn't answering. {START_HINT}")
    if result.returncode != 0:
        sys.exit(result.returncode)


def stop():
    try:
        if not session_is_running():
            print("No session is running; removing what is left of one.")
        elif not took_final_report():
            print("Couldn't take the final coverage report; removing the session anyway.", file=sys.stderr)
    finally:
        remove_session()


def took_final_report():
    """Whether the session printed its final report and wrote the coverage files."""
    try:
        return run_inside("finish").returncode == 0
    except SessionDidNotAnswer as error:
        print(error, file=sys.stderr)
        return False


def main():
    parser = argparse.ArgumentParser(description="Use modestmail one step at a time.", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    start_parser = commands.add_parser("start", help="start a session, replacing any running one")
    start_parser.add_argument("--device", choices=["laptop", "phone"], default="laptop")
    start_parser.add_argument("--config", default=DEFAULT_CONFIG, help="the config.json to serve, in the repository")
    do_parser = commands.add_parser("do", help="take one step, then print what the page shows")
    do_parser.add_argument("step", nargs=argparse.REMAINDER, help="the step and its arguments")
    commands.add_parser("coverage", help="print the coverage report so far")
    commands.add_parser("stop", help="print the final coverage report and remove the session")
    arguments = parser.parse_args()
    try:
        if arguments.command == "start":
            start(arguments.device, arguments.config)
        elif arguments.command == "do":
            ask("do", *arguments.step)
        elif arguments.command == "coverage":
            ask("coverage")
        else:
            stop()
    except (RuntimeError, OSError) as error:
        sys.exit(f"Error: {error}")


if __name__ == "__main__":
    main()
