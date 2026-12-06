#!/usr/bin/env python3
"""Runs the end-to-end tests: the client in Chromium against a real Stalwart, both in Docker.

    python3 tests/e2e/run.py [--keep] [unittest arguments...]

Each run starts a Stalwart of its own with the seeded mail, in container
modestmail-e2e-stalwart on 127.0.0.1:28081, and removes it afterwards unless --keep is given.
Arguments other than --keep go to unittest, such as a test module's name. Screenshots of
failing tests go to tests/e2e/output/.
"""

import argparse
import glob
import os
import subprocess
import sys

E2E = os.path.dirname(os.path.abspath(__file__))
REPOSITORY = os.path.dirname(os.path.dirname(E2E))
sys.path.insert(0, os.path.join(REPOSITORY, "dev"))

import stalwart  # noqa: E402

IMAGE = "modestmail-e2e:1.65.3"
CONTAINER = "modestmail-e2e-stalwart"
NETWORK = "modestmail-e2e"
HOST_PORT = 28081
LOCAL_URL = f"http://127.0.0.1:{HOST_PORT}"
OUTPUT = os.path.join(E2E, "output")
# Stalwart's most: the tests together make more requests a minute than its default limits allow.
UNLIMITED_RATE = {"count": 1000000, "period": 60000}


def build_image():
    print(f"Building {IMAGE}...", flush=True)
    stalwart.docker("build", "--quiet", "--tag", IMAGE, E2E)


def run_tests(unittest_arguments):
    os.makedirs(OUTPUT, exist_ok=True)
    for screenshot in glob.glob(os.path.join(OUTPUT, "*.png")):
        os.remove(screenshot)
    command = [
        "docker", "run", "--rm",
        "--network", NETWORK,
        "--volume", f"{REPOSITORY}:/work:ro",
        "--workdir", "/work",
        "--volume", f"{OUTPUT}:/output",
        "--env", "PYTHONDONTWRITEBYTECODE=1",
        "--env", f"MODESTMAIL_STALWART=http://{CONTAINER}:{stalwart.CONTAINER_HTTP_PORT}",
        IMAGE,
        "python3", "tests/e2e/inside.py", *unittest_arguments,
    ]
    sys.stdout.flush()
    return subprocess.run(command).returncode


def lift_rate_limits():
    admin = stalwart.admin_client(LOCAL_URL)
    limits = {"rateLimitAuthenticated": UNLIMITED_RATE, "rateLimitAnonymous": UNLIMITED_RATE}
    admin.call("x:Http/set", {"update": {"singleton": limits}})
    admin.call("x:Action/set", {"create": {"reload": {"@type": "ReloadSettings"}}})


def run_with_stalwart(unittest_arguments, keep):
    # A Stalwart left by --keep holds the mail its tests changed.
    stalwart.stop(CONTAINER)
    try:
        print(f"Starting Stalwart in container {CONTAINER}...", flush=True)
        stalwart.start(CONTAINER, NETWORK, host_port=HOST_PORT)
        stalwart.wait_until_ready(LOCAL_URL)
        stalwart.bootstrap(LOCAL_URL)
        lift_rate_limits()
        stalwart.seed(LOCAL_URL)
        return run_tests(unittest_arguments)
    finally:
        if keep:
            print(f"Stalwart is still running in container {CONTAINER}, at {LOCAL_URL}.")
        else:
            stalwart.stop(CONTAINER)
            stalwart.docker("network", "rm", NETWORK, check=False)


def main():
    parser = argparse.ArgumentParser(description="Run the end-to-end tests in Docker.", allow_abbrev=False)
    parser.add_argument("--keep", action="store_true", help="leave the test Stalwart running afterwards")
    arguments, unittest_arguments = parser.parse_known_args()
    try:
        build_image()
        returncode = run_with_stalwart(unittest_arguments, arguments.keep)
    except (RuntimeError, OSError) as error:
        sys.exit(f"Error: {error}")
    sys.exit(returncode)


if __name__ == "__main__":
    main()
