#!/usr/bin/env python3
"""Serve the modestmail client for development.

    python3 dev/serve.py [--port 8000] [--config dev/config.json] [--web web]

GET and HEAD of a file under --web serve that file (/ serves index.html), and /config.json serves
--config. Listens on 127.0.0.1 only.
"""

import argparse
import http.server
import os
import urllib.parse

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


class DevServerHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        self.serve_local_file(include_body=True)

    def do_HEAD(self):
        self.serve_local_file(include_body=False)

    def serve_local_file(self, include_body):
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
            self.send_plain_text(404, "Not found\n")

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


def parse_arguments():
    parser = argparse.ArgumentParser(description="Serve modestmail for development.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--config", default=os.path.join(REPOSITORY, "dev", "config.json"))
    parser.add_argument("--web", default=os.path.join(REPOSITORY, "web"))
    return parser.parse_args()


def main():
    arguments = parse_arguments()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", arguments.port), DevServerHandler)
    server.web_root = os.path.abspath(arguments.web)
    server.config_path = os.path.abspath(arguments.config)
    print(f"Serving {server.web_root} at http://127.0.0.1:{arguments.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
