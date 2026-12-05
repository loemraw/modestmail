#!/usr/bin/env python3
"""Serve the modestmail client and Stalwart on one origin.

    python3 dev/serve.py [--port 8000] [--stalwart http://127.0.0.1:28080]
                         [--config dev/config.json] [--web web]

GET and HEAD of a file under --web serve that file (/ serves index.html), and /config.json serves
--config. Every other request is passed on to Stalwart, Host header included, with the dev
account's credentials in place of any Authorization header the browser sent, as the sign-in
proxy in front of Stalwart does in a deployment. Stalwart's WWW-Authenticate headers are left
out of its answers, so the browser never asks for a password itself. WebSocket upgrades and
request bodies sent in chunks are not passed on: the client sends neither.
"""

import argparse
import base64
import http.client
import http.server
import os
import urllib.parse

from stalwart import HOST_PORT, PASSWORD, PUBLIC_URL, USER

REPOSITORY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".txt": "text/plain; charset=utf-8",
}

HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}

CHUNK_SIZE = 64 * 1024


class DevServerHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        self.serve_local_file_or_proxy(include_body=True)

    def do_HEAD(self):
        self.serve_local_file_or_proxy(include_body=False)

    def __getattr__(self, name):
        # BaseHTTPRequestHandler looks up do_<METHOD>; every method other than GET and HEAD
        # (POST, OPTIONS, PUT, PROPFIND, ...) goes to Stalwart.
        if name.startswith("do_"):
            return self.proxy_to_stalwart
        raise AttributeError(name)

    def serve_local_file_or_proxy(self, include_body):
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if path == "/config.json":
            self.send_local_file(self.server.config_path, include_body)
            return
        file_path = self.web_file_path(path)
        if file_path is None:
            self.send_plain_text(403, "Outside the web folder\n")
        elif os.path.isfile(file_path):
            self.send_local_file(file_path, include_body)
        else:
            self.proxy_to_stalwart()

    def web_file_path(self, path):
        """Return the file path under the web folder that path names, or None if it is outside."""
        web_root = os.path.realpath(self.server.web_root)
        relative = "index.html" if path == "/" else path.lstrip("/")
        try:
            file_path = os.path.realpath(os.path.join(web_root, relative))
        except ValueError:
            return None
        if os.path.commonpath([web_root, file_path]) != web_root:
            return None
        return file_path

    def send_local_file(self, file_path, include_body):
        try:
            with open(file_path, "rb") as file:
                content = file.read()
        except OSError:
            self.send_plain_text(404, "Not found\n")
            return
        extension = os.path.splitext(file_path)[1].lower()
        self.send_response(200)
        self.send_header("Content-Type", CONTENT_TYPES.get(extension, "application/octet-stream"))
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if include_body:
            self.wfile.write(content)

    def send_plain_text(self, status, text):
        content = text.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def proxy_to_stalwart(self):
        if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
            self.close_connection = True
            self.send_plain_text(411, "Request bodies need a Content-Length\n")
            return
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        stalwart = http.client.HTTPConnection(self.server.stalwart_host, self.server.stalwart_port)
        try:
            stalwart.putrequest(self.command, self.path, skip_host=True, skip_accept_encoding=True)
            for name, value in self.headers.items():
                if name.lower() not in HOP_BY_HOP_HEADERS and name.lower() != "authorization":
                    stalwart.putheader(name, value)
            stalwart.putheader("Authorization", self.server.authorization)
            stalwart.endheaders(body)
            response = stalwart.getresponse()
        except OSError as error:
            stalwart.close()
            self.send_plain_text(502, f"Stalwart did not answer: {error}\n")
            return
        try:
            self.relay_response(response)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        finally:
            stalwart.close()

    def relay_response(self, response):
        """Pass Stalwart's response on chunk by chunk, so event streams arrive as they are sent."""
        self.send_response_only(response.status, response.reason)
        for name, value in response.getheaders():
            if name.lower() not in HOP_BY_HOP_HEADERS and name.lower() != "www-authenticate":
                self.send_header(name, value)
        has_body = self.command != "HEAD" and response.status not in (204, 304) and response.status >= 200
        rechunk = has_body and response.getheader("Content-Length") is None
        if rechunk:
            self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self.log_request(response.status)
        while has_body:
            chunk = response.read1(CHUNK_SIZE)
            if not chunk:
                break
            self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk) if rechunk else chunk)
            self.wfile.flush()
        if rechunk:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()


def parse_arguments():
    parser = argparse.ArgumentParser(description="Serve modestmail and proxy Stalwart on one origin.")
    parser.add_argument("--port", type=int, default=urllib.parse.urlsplit(PUBLIC_URL).port)
    parser.add_argument("--stalwart", default=f"http://127.0.0.1:{HOST_PORT}")
    parser.add_argument("--config", default=os.path.join(REPOSITORY, "dev", "config.json"))
    parser.add_argument("--web", default=os.path.join(REPOSITORY, "web"))
    return parser.parse_args()


def main():
    arguments = parse_arguments()
    stalwart = urllib.parse.urlsplit(arguments.stalwart)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", arguments.port), DevServerHandler)
    server.web_root = os.path.abspath(arguments.web)
    server.config_path = os.path.abspath(arguments.config)
    server.stalwart_host = stalwart.hostname
    server.stalwart_port = stalwart.port or 80
    server.authorization = "Basic " + base64.b64encode(f"{USER}:{PASSWORD}".encode()).decode()
    print(f"Serving {server.web_root} at http://127.0.0.1:{arguments.port}/", flush=True)
    print(f"Everything else goes to Stalwart at {arguments.stalwart}", flush=True)
    print(f"Requests to Stalwart sign in as {USER}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
