#!/usr/bin/env python3
"""Fetch the third-party files listed in scripts/vendor.json into web/vendor/.

Each entry names an npm tarball, its sha512 integrity, and which files of the tarball to write
where. Every tarball is downloaded and checked before anything is written, so a mismatch
leaves the working tree as it was.
"""

import base64
import hashlib
import io
import json
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIST = ROOT / "scripts" / "vendor.json"


def download(url):
    # ProxyHandler() with no arguments uses the proxy named in the environment, if any.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler())
    with opener.open(url, timeout=60) as response:
        return response.read()


def integrity_matches(data, integrity):
    algorithm, _, expected = integrity.partition("-")
    if algorithm != "sha512":
        raise ValueError(f"unsupported integrity algorithm {algorithm!r}")
    actual = base64.b64encode(hashlib.sha512(data).digest()).decode("ascii")
    return actual == expected


def files_from_tarball(data, wanted):
    """Returns {destination: bytes} for each tarball path in `wanted`."""
    found = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for source, destination in wanted.items():
            member = archive.extractfile(source)
            if member is None:
                raise ValueError(f"{source} is not a file in the tarball")
            found[destination] = member.read()
    return found


def main():
    entries = json.loads(LIST.read_text())
    to_write = {}
    for entry in entries:
        label = f"{entry['name']} {entry['version']}"
        print(f"Downloading {label} from {entry['tarball']}")
        data = download(entry["tarball"])
        if not integrity_matches(data, entry["integrity"]):
            print(f"{label}: the tarball doesn't match its integrity; nothing written.", file=sys.stderr)
            return 1
        to_write.update(files_from_tarball(data, entry["files"]))

    for destination, content in to_write.items():
        path = ROOT / destination
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        print(f"Wrote {destination}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
