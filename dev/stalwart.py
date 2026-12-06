#!/usr/bin/env python3
"""A Stalwart mail server in Docker, with a test account and seeded mail.

    python3 dev/stalwart.py up      start (or reuse) the server, set it up, seed an empty account
    python3 dev/stalwart.py down    remove the container and its data
    python3 dev/stalwart.py reset   down, then up
    python3 dev/stalwart.py seed    import the seed set, even into an account that has mail

The functions start, wait_until_ready, bootstrap, seed and stop can also be imported, so a test
runner can start a server of its own on another container name and network.
"""

import argparse
import base64
import datetime
import email.utils
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

IMAGE = "stalwartlabs/stalwart:v1.2.3@sha256:73444fbe4c57f17dd63eb0b602c3377d46089fc6887730e8eede34d7108d3191"
PUBLIC_URL = "http://127.0.0.1:8000"
DOMAIN = "example.test"
USER = "alice@example.test"
PASSWORD = "alice-dev-password"
ADMIN_USER = "admin"
ADMIN_PASSWORD = "admin-dev-password"
CONTAINER = "modestmail-dev-stalwart"
NETWORK = "modestmail-dev"
HOST_PORT = 28080

LOCAL_URL = f"http://127.0.0.1:{HOST_PORT}"
CONTAINER_HTTP_PORT = 8080
DATA_STORE_CONFIG = {"@type": "RocksDb", "path": "/var/lib/stalwart/"}
SEED_FOLDER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "seed")

JMAP_CORE = "urn:ietf:params:jmap:core"
JMAP_MAIL = "urn:ietf:params:jmap:mail"
STALWART_MANAGEMENT = "urn:stalwart:jmap"

LOCAL_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def docker(*arguments, check=True):
    result = subprocess.run(["docker", *arguments], capture_output=True, text=True)
    if check and result.returncode != 0:
        raise RuntimeError(f"docker {' '.join(arguments)} failed: {result.stderr.strip()}")
    return result


def container_state(container):
    """Return "running", "exited", "created", ... or None when the container does not exist."""
    result = docker("ps", "--all", "--filter", f"name=^{container}$", "--format", "{{.State}}")
    return result.stdout.strip() or None


def ensure_network(network):
    if docker("network", "inspect", network, check=False).returncode != 0:
        docker("network", "create", network)


def start(container, network, host_port=None):
    """Start the server in a container on network, or reuse the container if it exists.

    host_port publishes Stalwart's HTTP port on 127.0.0.1; None publishes nothing.
    Stalwart publishes PUBLIC_URL in its OAuth and JMAP documents, and ADMIN_USER is its
    administrator, both set through the container's environment.
    """
    ensure_network(network)
    state = container_state(container)
    if state == "running":
        return
    if state is None:
        create_container(container, network, host_port)
    if state in (None, "created"):
        copy_data_store_config(container)
    docker("start", container)


def create_container(container, network, host_port):
    arguments = [
        "create",
        "--name", container,
        "--network", network,
        "--init",
        "--env", f"STALWART_PUBLIC_URL={PUBLIC_URL}",
        "--env", f"STALWART_RECOVERY_ADMIN={ADMIN_USER}:{ADMIN_PASSWORD}",
    ]
    if host_port is not None:
        arguments += ["--publish", f"127.0.0.1:{host_port}:{CONTAINER_HTTP_PORT}"]
    docker(*arguments, IMAGE)


def copy_data_store_config(container):
    # Without config.json Stalwart starts its setup wizard; with it, it starts normally on an
    # empty data store and is then set up through its management API.
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "config.json")
        with open(path, "w") as file:
            json.dump(DATA_STORE_CONFIG, file)
        os.chmod(path, 0o644)
        docker("cp", path, f"{container}:/etc/stalwart/config.json")


def stop(container):
    """Remove the container together with its data. Return False if there was no container."""
    if container_state(container) is None:
        return False
    docker("rm", "--force", "--volumes", container)
    return True


def http_request(method, url, body=None, headers=None):
    request = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    with LOCAL_HTTP.open(request, timeout=30) as response:
        return response.read()


def basic_auth(username, password):
    credentials = base64.b64encode(f"{username}:{password}".encode()).decode()
    return {"Authorization": f"Basic {credentials}"}


def with_origin(url, base_url):
    base = urllib.parse.urlsplit(base_url)
    return urllib.parse.urlsplit(url)._replace(scheme=base.scheme, netloc=base.netloc).geturl()


class JmapClient:
    """JMAP over HTTP Basic auth, reaching Stalwart at base_url.

    The session's URLs name PUBLIC_URL, the dev server, which may not be running, so they are
    rewritten to base_url.
    """

    def __init__(self, base_url, username, password, capabilities):
        self.auth_headers = basic_auth(username, password)
        self.capabilities = capabilities
        session = json.loads(http_request("GET", base_url + "/jmap/session", headers=self.auth_headers))
        self.api_url = with_origin(session["apiUrl"], base_url)
        self.upload_url = with_origin(session["uploadUrl"], base_url)
        self.account_id = session["primaryAccounts"].get(JMAP_MAIL)

    def call(self, method, arguments):
        body = json.dumps({"using": self.capabilities, "methodCalls": [[method, arguments, "0"]]})
        headers = {"Content-Type": "application/json", **self.auth_headers}
        response = json.loads(http_request("POST", self.api_url, body.encode(), headers))
        name, result, _ = response["methodResponses"][0]
        if name == "error":
            raise RuntimeError(f"{method} failed: {result}")
        for failure in ("notCreated", "notUpdated", "notDestroyed"):
            if result.get(failure):
                raise RuntimeError(f"{method} failed: {result[failure]}")
        return result

    def upload(self, content, content_type):
        url = self.upload_url.replace("{accountId}", self.account_id)
        headers = {"Content-Type": content_type, **self.auth_headers}
        return json.loads(http_request("POST", url, content, headers))["blobId"]


def admin_client(base_url):
    return JmapClient(base_url, ADMIN_USER, ADMIN_PASSWORD, [JMAP_CORE, STALWART_MANAGEMENT])


def user_client(base_url):
    return JmapClient(base_url, USER, PASSWORD, [JMAP_CORE, JMAP_MAIL])


def wait_until_ready(base_url, timeout=60):
    deadline = time.monotonic() + timeout
    while not is_ready(base_url):
        if time.monotonic() > deadline:
            raise TimeoutError(f"Stalwart did not answer at {base_url} within {timeout} seconds")
        time.sleep(0.5)


def is_ready(base_url):
    try:
        http_request("GET", base_url + "/healthz/ready")
        return True
    except urllib.error.HTTPError as error:
        if error.code == 503:
            return False
        message = f"{base_url}/healthz/ready answered {error.code}; is another server using that port?"
        raise RuntimeError(message) from None
    except (urllib.error.URLError, ConnectionError):
        return False


def bootstrap(base_url):
    """Set up the domain, the server settings, the user and the user's mailboxes. Idempotent."""
    admin = admin_client(base_url)
    domain_id = ensure_domain(admin, DOMAIN)
    configure_server(admin, domain_id)
    ensure_user(admin, domain_id)
    ensure_mailboxes(user_client(base_url))


def lift_limits(base_url):
    """For a test server: no limit on requests, and none on mail delivered to the user.

    A test run makes more requests a minute than Stalwart's default limits allow, and sends the
    user more mail an hour than its default inbound throttles let through.
    """
    admin = admin_client(base_url)
    unlimited = {"count": 1000000, "period": 60000}
    limits = {"rateLimitAuthenticated": unlimited, "rateLimitAnonymous": unlimited}
    admin.call("x:Http/set", {"update": {"singleton": limits}})
    throttles = admin.call("x:MtaInboundThrottle/get", {"ids": None, "properties": ["id"]})["list"]
    off = {throttle["id"]: {"enable": False} for throttle in throttles}
    if off:
        admin.call("x:MtaInboundThrottle/set", {"update": off})
    admin.call("x:Action/set", {"create": {"reload": {"@type": "ReloadSettings"}}})


def ensure_domain(admin, name):
    domain_ids = admin.call("x:Domain/query", {})["ids"]
    domains = admin.call("x:Domain/get", {"ids": domain_ids, "properties": ["name"]})["list"]
    for domain in domains:
        if domain["name"] == name:
            return domain["id"]
    return admin.call("x:Domain/set", {"create": {"domain": {"name": name}}})["created"]["domain"]["id"]


def configure_server(admin, domain_id):
    settings = {"defaultHostname": f"mail.{DOMAIN}", "defaultDomainId": domain_id}
    admin.call("x:SystemSettings/set", {"update": {"singleton": settings}})
    log_to_container_output(admin)
    admin.call("x:Action/set", {"create": {"reload": {"@type": "ReloadSettings"}}})


def log_to_container_output(admin):
    tracers = admin.call("x:Tracer/get", {"ids": None})["list"]
    if any(tracer["@type"] == "Stdout" for tracer in tracers):
        return
    stdout_tracer = {"@type": "Stdout", "level": "info", "ansi": False, "buffered": False}
    admin.call(
        "x:Tracer/set",
        {"destroy": [tracer["id"] for tracer in tracers], "create": {"stdout": stdout_tracer}},
    )


def ensure_user(admin, domain_id):
    local_part = USER.split("@")[0]
    account_ids = admin.call("x:Account/query", {})["ids"]
    accounts = admin.call("x:Account/get", {"ids": account_ids, "properties": ["name", "domainId"]})["list"]
    if any(account["name"] == local_part and account["domainId"] == domain_id for account in accounts):
        return
    user = {
        "@type": "User",
        "name": local_part,
        "domainId": domain_id,
        "credentials": {"0": {"@type": "Password", "secret": PASSWORD}},
    }
    admin.call("x:Account/set", {"create": {"user": user}})


def ensure_mailboxes(client):
    mailboxes = client.call("Mailbox/get", {"accountId": client.account_id})["list"]
    to_create = {}
    if not any(mailbox["role"] == "archive" for mailbox in mailboxes):
        to_create["archive"] = {"name": "Archive", "role": "archive"}
    if not any(mailbox["name"] == "Receipts" for mailbox in mailboxes):
        to_create["receipts"] = {"name": "Receipts"}
    if to_create:
        client.call("Mailbox/set", {"accountId": client.account_id, "create": to_create})


def has_mail(base_url):
    client = user_client(base_url)
    return bool(client.call("Email/query", {"accountId": client.account_id, "limit": 1})["ids"])


def seed(base_url):
    """Import dev/seed/ into the user's account, with dates moved so the newest mail is recent."""
    client = user_client(base_url)
    mailbox_ids = mailbox_ids_by_role_and_name(client)
    with open(os.path.join(SEED_FOLDER, "index.json")) as file:
        entries = json.load(file)
    # Oldest first, so each reply is imported after the message it answers.
    entries.sort(key=lambda entry: parse_iso_datetime(entry["receivedAt"]))
    shift = date_shift_to_now(entries)
    missing = sorted({entry["mailbox"] for entry in entries} - mailbox_ids.keys())
    if missing:
        raise RuntimeError(f"dev/seed/index.json names mailboxes {USER} doesn't have: {', '.join(missing)}")
    # Every file is read before anything is imported, so a missing one imports nothing.
    messages = [(entry, read_seed_message(entry["file"], shift)) for entry in entries]
    for entry, message in messages:
        blob_id = client.upload(message, "message/rfc822")
        email_to_import = {
            "blobId": blob_id,
            "mailboxIds": {mailbox_ids[entry["mailbox"]]: True},
            "keywords": entry["keywords"],
            "receivedAt": format_utc(parse_iso_datetime(entry["receivedAt"]) + shift),
        }
        client.call("Email/import", {"accountId": client.account_id, "emails": {"email": email_to_import}})
    print(f"Imported {len(entries)} messages into {USER}.")


def mailbox_ids_by_role_and_name(client):
    mailboxes = client.call("Mailbox/get", {"accountId": client.account_id})["list"]
    ids = {mailbox["name"]: mailbox["id"] for mailbox in mailboxes}
    ids.update({mailbox["role"]: mailbox["id"] for mailbox in mailboxes if mailbox["role"]})
    return ids


def parse_iso_datetime(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def format_utc(moment):
    return moment.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def date_shift_to_now(entries):
    # The seed set's dates are fixed; moving them all by the same amount, so the newest message
    # arrived a few minutes ago, keeps some mail from today whenever the seed is imported.
    newest = max(parse_iso_datetime(entry["receivedAt"]) for entry in entries)
    now = datetime.datetime.now(datetime.timezone.utc)
    return now - datetime.timedelta(minutes=5) - newest


def read_seed_message(file_name, shift):
    with open(os.path.join(SEED_FOLDER, file_name), "rb") as file:
        message = shift_date_header(file.read(), shift)
    # The seed files have LF line endings; mail on the wire has CRLF.
    return message.replace(b"\n", b"\r\n")


def shift_date_header(message, shift):
    header_end = message.find(b"\n\n")
    headers, body = message[:header_end], message[header_end:]
    match = re.search(rb"^Date: (.*)$", headers, re.MULTILINE)
    sent_at = email.utils.parsedate_to_datetime(match.group(1).decode().strip()) + shift
    new_header = b"Date: " + email.utils.format_datetime(sent_at).encode()
    return headers[: match.start()] + new_header + headers[match.end() :] + body


def print_mailbox_counts(base_url):
    client = user_client(base_url)
    properties = ["name", "role", "totalEmails", "unreadEmails", "totalThreads"]
    mailboxes = client.call("Mailbox/get", {"accountId": client.account_id, "properties": properties})["list"]
    for mailbox in sorted(mailboxes, key=lambda mailbox: mailbox["name"]):
        role = f" ({mailbox['role']})" if mailbox["role"] else ""
        print(
            f"  {mailbox['name']}{role}: {mailbox['totalEmails']} emails, "
            f"{mailbox['unreadEmails']} unread, {mailbox['totalThreads']} threads"
        )


def up():
    start(CONTAINER, NETWORK, HOST_PORT)
    wait_until_ready(LOCAL_URL)
    bootstrap(LOCAL_URL)
    if has_mail(LOCAL_URL):
        print(f"{USER} already has mail; not seeding.")
    else:
        seed(LOCAL_URL)
    print(f"Stalwart is running in container {CONTAINER}, at {LOCAL_URL} on this machine.")
    print(f"Open {PUBLIC_URL} with python3 dev/serve.py running.")
    print(f"Account: {USER}")
    print(f"Password: {PASSWORD}")
    print(f"Mailboxes of {USER}:")
    print_mailbox_counts(LOCAL_URL)


def down():
    if stop(CONTAINER):
        print(f"Removed container {CONTAINER} and its data.")
    else:
        print(f"There is no container {CONTAINER}.")


def main():
    parser = argparse.ArgumentParser(description="Run Stalwart in Docker for modestmail development.")
    parser.add_argument("command", choices=["up", "down", "reset", "seed"])
    command = parser.parse_args().command
    try:
        if command in ("down", "reset"):
            down()
        if command in ("up", "reset"):
            up()
        if command == "seed":
            seed(LOCAL_URL)
    except (RuntimeError, OSError) as error:
        sys.exit(f"Error: {error}")


if __name__ == "__main__":
    main()
