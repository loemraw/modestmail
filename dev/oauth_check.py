#!/usr/bin/env python3
"""Sign in to Stalwart through dev/serve.py the way modestmail does, without a browser.

    python3 dev/oauth_check.py

Needs python3 dev/stalwart.py up and python3 dev/serve.py running. Each step prints what it sends
and what it gets back: discovery, dynamic client registration, the authorization request with
PKCE, the requests Stalwart's sign-in page makes (sign-in and consent), the token exchange, a
refresh, the JMAP session, a Mailbox/get call and revocation. Exits 1 at the first failed check.
"""

import base64
import gzip
import hashlib
import http.client
import json
import re
import secrets
import sys
import urllib.parse

from stalwart import PASSWORD, PUBLIC_URL, USER

REDIRECT_URI = PUBLIC_URL + "/"
MAIL_SCOPE = "urn:ietf:params:oauth:scope:mail"
REGISTRATION = {
    "redirect_uris": [REDIRECT_URI],
    "token_endpoint_auth_method": "none",
    "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"],
    "client_name": "modestmail",
    # A dynamically registered client may request only the scopes it registered, and a token
    # without the mail scope gets a JMAP session with no capabilities.
    "scope": MAIL_SCOPE,
}
DISCOVERY_PATHS = [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
]


class CheckFailed(Exception):
    pass


def check(condition, message):
    if not condition:
        raise CheckFailed(message)


def send(method, url, body=None, headers=None):
    """Send one request without following redirects; return status, headers and decoded body."""
    parts = urllib.parse.urlsplit(url)
    target = parts.path + (f"?{parts.query}" if parts.query else "")
    connection = http.client.HTTPConnection(parts.hostname, parts.port, timeout=30)
    try:
        connection.request(method, target, body=body, headers=headers or {})
        response = connection.getresponse()
        content = response.read()
    finally:
        connection.close()
    if response.getheader("Content-Encoding") == "gzip":
        content = gzip.decompress(content)
    return response.status, response.headers, content


def send_form(url, fields):
    body = urllib.parse.urlencode(fields)
    return send("POST", url, body, {"Content-Type": "application/x-www-form-urlencoded"})


def send_sign_in_page_request(body):
    """POST /api/auth as Stalwart's sign-in page script does."""
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Origin": PUBLIC_URL}
    status, _, content = send("POST", PUBLIC_URL + "/api/auth", json.dumps(body), headers)
    check(status == 200, f"/api/auth answered {status}: {content!r}")
    return json.loads(content)


def bearer(access_token):
    return {"Authorization": f"Bearer {access_token}"}


def step(title):
    print(f"\n=== {title}")


def show(data):
    print(json.dumps(data, indent=2))


def shortened(token):
    return token[:12] + "..."


def show_token_response(tokens):
    shown = dict(tokens)
    for field in ("access_token", "refresh_token", "id_token"):
        if field in shown:
            shown[field] = shortened(shown[field])
    show(shown)


def discover():
    step("1. Discovery")
    documents = {}
    for path in DISCOVERY_PATHS:
        status, _, content = send("GET", PUBLIC_URL + path)
        print(f"GET {path} -> {status}")
        check(status == 200, f"{path} answered {status}")
        documents[path] = json.loads(content)
        show(documents[path])
    metadata = documents["/.well-known/oauth-authorization-server"]
    check(metadata["issuer"] == PUBLIC_URL, f"issuer is {metadata['issuer']}, not {PUBLIC_URL}")
    check("S256" in metadata["code_challenge_methods_supported"], "S256 PKCE is not supported")
    return metadata


def register_client(metadata):
    step("2. Dynamic client registration")
    print(f"POST {metadata['registration_endpoint']}")
    show(REGISTRATION)
    headers = {"Content-Type": "application/json"}
    status, _, content = send("POST", metadata["registration_endpoint"], json.dumps(REGISTRATION), headers)
    print(f"-> {status}")
    client = json.loads(content)
    show(client)
    check(status == 201, f"registration answered {status}")
    check(client["redirect_uris"] == [REDIRECT_URI], "the redirect URI was not registered as sent")
    return client["client_id"]


def pkce_pair():
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def open_sign_in_page(metadata, client_id, challenge, state):
    step("3. Authorization request (the browser opens Stalwart's sign-in page)")
    query = urllib.parse.urlencode(
        {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "scope": MAIL_SCOPE,
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    status, headers, page = send("GET", f"{metadata['authorization_endpoint']}?{query}")
    print(f"GET {metadata['authorization_endpoint']}?{query}")
    print(f"-> {status} {headers['Content-Type']}")
    check(status == 200, f"the sign-in page answered {status}")
    html = page.decode()
    print("Title:", re.search(r"<title>(.*?)</title>", html).group(1))
    print("Inputs:", re.findall(r'<input[^>]* id="([^"]+)"', html))
    print("Buttons:", re.findall(r'<button[^>]* id="([^"]+)"', html))
    for asset in re.findall(r'(?:src|href)="(/[^"]+)"', html) + ["/logo"]:
        status, headers, _ = send("GET", PUBLIC_URL + asset)
        redirect = f" -> Location: {headers['Location']}" if "Location" in headers else ""
        print(f"GET {asset} -> {status} {headers.get('Content-Type', '')}{redirect}")
    return query


def sign_in_and_consent(query, state, issuer):
    step("4. Sign-in and consent (the requests the sign-in page makes)")
    client_url = f"{PUBLIC_URL}/api/auth/client?{query}"
    status, _, content = send("GET", client_url, headers={"Accept": "application/json"})
    print(f"GET /api/auth/client?<authorization query> -> {status}")
    show(json.loads(content))
    sign_in = {"type": "authCode", "accountName": USER, "accountSecret": PASSWORD, "query": query}
    print("POST /api/auth")
    show({**sign_in, "query": "<authorization query>"})
    result = send_sign_in_page_request(sign_in)
    show(result)
    if result["type"] == "consentRequired":
        consent = {"type": "authConsent", "token": result["token"], "query": query, "consent": True}
        print("POST /api/auth (the Allow button)")
        show({**consent, "query": "<authorization query>"})
        result = send_sign_in_page_request(consent)
        show(result)
    check(result["type"] == "authenticated", f"sign-in ended with {result}")
    location = result["location"]
    print(f"The browser goes to {location}")
    check(location.startswith(REDIRECT_URI + "?"), "the redirect does not go to the registered redirect URI")
    parameters = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(location).query))
    check(parameters.get("state") == state, "the redirect carries another state")
    check(parameters.get("iss") == issuer, "the redirect carries another issuer")
    check("code" in parameters, "the redirect carries no code")
    return parameters["code"]


def exchange_code(metadata, client_id, code, verifier):
    step("5. Token exchange")
    fields = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": REDIRECT_URI,
        "client_id": client_id,
        "code_verifier": verifier,
    }
    print(f"POST {metadata['token_endpoint']}")
    show({**fields, "code": shortened(code), "client_id": shortened(client_id)})
    status, _, content = send_form(metadata["token_endpoint"], fields)
    print(f"-> {status}")
    tokens = json.loads(content)
    show_token_response(tokens)
    check(status == 200, f"the token endpoint answered {status}")
    check(tokens["token_type"].lower() == "bearer", "the access token is not a bearer token")
    check("refresh_token" in tokens, "no refresh token")
    return tokens


def refresh(metadata, client_id, refresh_token):
    step("6. Refresh")
    fields = {"grant_type": "refresh_token", "refresh_token": refresh_token, "client_id": client_id}
    print(f"POST {metadata['token_endpoint']}")
    show({**fields, "refresh_token": shortened(refresh_token), "client_id": shortened(client_id)})
    status, _, content = send_form(metadata["token_endpoint"], fields)
    print(f"-> {status}")
    tokens = json.loads(content)
    show_token_response(tokens)
    check(status == 200, f"the refresh answered {status}")
    print(f"New refresh token: {tokens.get('refresh_token') not in (None, refresh_token)}")
    return tokens


def jmap_session(access_token):
    step("7. JMAP session with the Bearer token")
    status, headers, _ = send("GET", PUBLIC_URL + "/.well-known/jmap", headers=bearer(access_token))
    print(f"GET /.well-known/jmap -> {status} Location: {headers.get('Location')}")
    check(status in (301, 302, 307, 308), f"/.well-known/jmap answered {status}")
    session_url = urllib.parse.urljoin(PUBLIC_URL + "/.well-known/jmap", headers["Location"])
    status, _, content = send("GET", session_url, headers=bearer(access_token))
    print(f"GET {session_url} -> {status}")
    check(status == 200, f"the session answered {status}")
    session = json.loads(content)
    show(session)
    check("urn:ietf:params:jmap:mail" in session["capabilities"], "the session has no mail capability")
    return session


def get_mailboxes(session, access_token):
    step("8. Mailbox/get")
    account_id = session["primaryAccounts"]["urn:ietf:params:jmap:mail"]
    request = {
        "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
        "methodCalls": [["Mailbox/get", {"accountId": account_id, "properties": ["name", "role"]}, "0"]],
    }
    print(f"POST {session['apiUrl']}")
    show(request)
    headers = {"Content-Type": "application/json", **bearer(access_token)}
    status, _, content = send("POST", session["apiUrl"], json.dumps(request), headers)
    print(f"-> {status}")
    check(status == 200, f"the JMAP API answered {status}")
    name, result, _ = json.loads(content)["methodResponses"][0]
    check(name == "Mailbox/get", f"Mailbox/get failed: {result}")
    for mailbox in result["list"]:
        print(f"  {mailbox['name']} (role: {mailbox['role']})")
    check(any(mailbox["role"] == "inbox" for mailbox in result["list"]), "no inbox")


def revoke(metadata, client_id, tokens):
    step("9. Revocation")
    fields = {"token": tokens["refresh_token"], "client_id": client_id}
    print(f"POST {metadata['revocation_endpoint']}")
    show({"token": shortened(fields["token"]), "client_id": shortened(client_id)})
    status, _, content = send_form(metadata["revocation_endpoint"], fields)
    print(f"-> {status} {content!r}")
    check(status == 200, f"revocation answered {status}")
    status, _, _ = send("GET", PUBLIC_URL + "/jmap/session", headers=bearer(tokens["access_token"]))
    print(f"GET /jmap/session with the revoked grant's access token -> {status}")
    check(status == 401, "the access token still works after revocation")


def main():
    try:
        metadata = discover()
        client_id = register_client(metadata)
        verifier, challenge = pkce_pair()
        state = secrets.token_urlsafe(16)
        query = open_sign_in_page(metadata, client_id, challenge, state)
        code = sign_in_and_consent(query, state, metadata["issuer"])
        tokens = exchange_code(metadata, client_id, code, verifier)
        tokens = refresh(metadata, client_id, tokens["refresh_token"])
        session = jmap_session(tokens["access_token"])
        get_mailboxes(session, tokens["access_token"])
        revoke(metadata, client_id, tokens)
    except CheckFailed as failure:
        print(f"\nFAILED: {failure}")
        sys.exit(1)
    except ConnectionRefusedError:
        print(f"\nFAILED: nothing answers at {PUBLIC_URL}; start python3 dev/serve.py")
        sys.exit(1)
    print("\nOK: signed in with OAuth, used JMAP with the Bearer token, and revoked it.")


if __name__ == "__main__":
    main()
