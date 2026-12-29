#!/usr/bin/env python3
"""Generate the Store's release and branch listings for the published apps."""

from __future__ import annotations

import glob
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import urllib.parse
import urllib.request


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PACKAGES = os.path.join(ROOT, "packages")
REPOSITORY = os.environ.get("GITHUB_REPOSITORY", "alexp50/bmw-apps")
APP_REQUIRES = {"idrive7-renderd": "2.1.7", "mgu-inputgate": "1.0.0"}
# The rest of apps/ and packages/ are archives, not Store inventory.
# Both GitHub channels use these IDs. Shared platform tools come from the
# original Store sources and must never be republished under the same IDs.
STORE_APPS = {"cluster_light_keeper", "dpf_monitor", "rear_comfort"}
STORE_TOOLS = {"mgu-cluster-light-keeper": "components/cluster-light-keeper-helper"}


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_package(path: str) -> dict:
    with tarfile.open(path, "r:gz") as tf:
        names = set(tf.getnames())
        if "package/package.json" in names:
            data = json.load(tf.extractfile("package/package.json"))
            data["kind"] = "app"
            data["id"] = data["name"]
            return data
        if "component.json" in names:
            return json.load(tf.extractfile("component.json"))
    raise ValueError(f"No app or component manifest in {path}")


def next_tag() -> str:
    requested = os.environ.get("INPUT_TAG", "").strip()
    if requested:
        return requested
    try:
        tags = subprocess.check_output(["git", "tag", "-l", "v*"], cwd=ROOT, text=True).split()
    except Exception:
        tags = []
    versions = []
    for tag in tags:
        match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", tag)
        if match:
            versions.append(tuple(map(int, match.groups())))
    if not versions:
        return "v1.0.0"
    major, minor, patch = max(versions)
    return f"v{major}.{minor}.{patch + 1}"


def version_key(value: str) -> tuple:
    """Order the simple semantic versions used by MGU packages."""
    main, separator, prerelease = value.partition("-")
    numbers = tuple(int(part) if part.isdigit() else 0 for part in main.split("."))
    return numbers, 1 if not separator else 0, prerelease


def current_cluster():
    """Read the exact package offered by the upstream Store, without installing it."""
    origin = "https://github.com/TheoneLT83/Cluster-apps/releases/download"
    app = "robertn_waze_cluster"

    def fetch(relative, limit):
        with urllib.request.urlopen(f"{origin}/{relative}", timeout=20) as reply:
            data = reply.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Oversized upstream response")
        return data

    catalog = json.loads(fetch("catalog/catalog.json", 2**20))
    entry, = [c for c in catalog["components"] if c["id"] == app]
    version = entry["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Unexpected Cluster Functions version")
    tag = f"{app}%40{version}"
    data = fetch(f"{tag}/{tag}.tgz", 16 * 2**20)
    artifact = entry["artifact"]
    if len(data) != artifact["size"] or hashlib.sha256(data).hexdigest() != artifact["sha256"]:
        raise ValueError("Cluster Functions archive differs from the upstream Store catalog")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        def read(name):
            member = archive.getmember(name)
            if not member.isfile() or member.size > 160 * 1024:
                raise ValueError(f"Unexpected upstream file: {name}")
            return archive.extractfile(member).read()
        pkg = json.loads(read("package.json"))
        if (pkg["name"], pkg["version"]) != (app, version):
            raise ValueError("Cluster Functions package identity mismatch")
        return version, {name: read("javascript/" + name).decode("utf-8")
                         for name in ("app.js", "full_map.js", "hud_overlay.js")}


def check_cluster(app, helper_path, helper):
    source = Path(ROOT, "apps/cluster_light_keeper/app.json")
    required = json.loads(source.read_text(encoding="utf-8"))["requires"][helper["id"]]
    if not (app["version"] == helper["version"] == required
            == app.get("requires", {}).get(helper["id"], required)):
        raise ValueError("THE 7 and its background check must ship together")
    folder = Path(ROOT, STORE_TOOLS[helper["id"]], "files")
    with tarfile.open(helper_path, "r:gz") as package:
        for name in ("keeper.js", "cluster-patch.js", "cluster-layout.js", "cluster-releases.json", "cluster-verify.js", "send-reports.js"):
            if package.extractfile("files/" + name).read() != (folder / name).read_bytes():
                raise ValueError(f"Rebuild THE 7 background check: stale {name}")
    version, files = current_cluster()
    # Run the installed matcher's compile-only transforms. Never execute upstream code.
    subprocess.run(["node", "-e", """
        const patch = require('./cluster-patch');
        const {version, files} = JSON.parse(require('fs').readFileSync(0, 'utf8'));
        const fingerprints = {};
        for (const name of Object.keys(files)) fingerprints[name] = patch.hash(files[name]);
        const verified = patch.resolveVersion(version, fingerprints);
        if (!verified) throw Error('Replay and review Cluster Functions ' + version + ' before publishing THE 7');
        for (const name of patch.displayFiles) patch.build(name, Buffer.from(files[name]), verified);
        console.log('Cluster Functions ' + version + ' verified against ' + verified);
    """], cwd=folder, input=json.dumps(dict(version=version, files=files)).encode(),
        check=True, timeout=15)


def main() -> None:
    package_paths = sorted(glob.glob(os.path.join(PACKAGES, "*.tgz")))
    if not package_paths:
        raise SystemExit("No .tgz packages found in packages/")

    # Old package releases stay in packages/ so their GitHub assets remain
    # reproducible. The Store catalog must contain exactly one entry per ID.
    published = STORE_APPS | STORE_TOOLS.keys()
    latest = {}
    for path in package_paths:
        if os.path.basename(path).split("@", 1)[0] not in published:
            continue
        manifest = read_package(path)
        component_id = manifest["id"]
        expected = "app" if component_id in STORE_APPS else "tool"
        if manifest["kind"] != expected or os.path.basename(path) != f"{component_id}@{manifest['version']}.tgz":
            raise ValueError(f"Unexpected package identity: {path}")
        current = latest.get(component_id)
        if current is None or version_key(manifest["version"]) > version_key(current[1]["version"]):
            latest[component_id] = (path, manifest)
    missing = published - latest.keys()
    if missing:
        raise ValueError(f"Missing Store packages: {sorted(missing)}")
    check_cluster(latest["cluster_light_keeper"][1], *latest["mgu-cluster-light-keeper"])
    selected = sorted(latest.values(), key=lambda item: item[1]["id"])

    components = []
    branch = []
    apps_meta = {}
    app_notes = []
    tool_notes = []

    for path, manifest in selected:
        component_id = manifest["id"]
        kind = manifest.get("kind", "app")
        app_source = os.path.join(ROOT, "apps", component_id, "app.json")
        source_manifest = {}
        if kind == "app" and os.path.isfile(app_source):
            with open(app_source, encoding="utf-8") as stream:
                source_manifest = json.load(stream)
            if source_manifest.get("version") != manifest.get("version"):
                raise ValueError(f"Version mismatch for {component_id}")
        title = source_manifest.get("title") or manifest.get("productName") or manifest.get("title") or component_id
        description = source_manifest.get("description") or manifest.get("description", "")
        requires = dict(manifest.get("requires") or {})
        if kind == "app":
            requires = {
                **APP_REQUIRES,
                **(source_manifest.get("requires") or {}), **requires,
            }
        filename = os.path.basename(path)
        release_tag = f"{component_id}@{manifest['version']}"
        artifact_url = "https://github.com/{}/releases/download/{}/{}".format(
            REPOSITORY, urllib.parse.quote(release_tag, safe="@"), urllib.parse.quote(filename, safe="@")
        )
        artifact = {
            "name": filename,
            "size": os.path.getsize(path),
            "sha256": sha256(path),
            "url": artifact_url,
        }
        item = {
            "id": component_id,
            "kind": kind,
            "version": manifest["version"],
            "title": title,
            "description": description,
            "mguHmi": manifest.get("mguHmi") or ["ID7"],
            "artifact": artifact,
            "uninstallable": manifest.get("uninstallable", True),
        }
        if requires:
            item["requires"] = requires
        if manifest.get("mguProvides"):
            item["mguProvides"] = manifest["mguProvides"]
        components.append(item)

        note = f"* **{title}** `{manifest['version']}` — {description}"
        if kind == "app":
            branch.append({
                "id": component_id, "kind": "app", "path": f"apps/{component_id}",
                "mguHmi": item["mguHmi"], "requires": requires,
                "build": {"python": "kit/tools/build.py", "args": ["{id}"],
                          "sdk": "oap-sdk", "output": "dist/{id}@{version}.tgz"},
            })
            icon_name = f"{component_id}.png"
            icon_path = os.path.join(ROOT, icon_name)
            meta = {
                "title": title,
                "description": description,
                "author": source_manifest.get("vendor") or manifest.get("author", "alexp50"),
            }
            if os.path.isfile(icon_path):
                meta.update({"icon": icon_name, "iconSha256": sha256(icon_path)})
            apps_meta[component_id] = meta
            item["author"] = meta["author"]
            if "icon" in meta:
                item["icon"] = meta["icon"]
                item["iconSha256"] = meta["iconSha256"]
            app_notes.append(note)
        else:
            branch.append({"id": component_id, "kind": "tool", "path": STORE_TOOLS[component_id]})
            tool_notes.append(note)

    components.sort(key=lambda item: (item["kind"] != "app", item["title"].lower()))
    with open(os.path.join(ROOT, "mgu-repo.json"), "w", encoding="utf-8", newline="\n") as stream:
        json.dump({"schema": 1, "components": branch}, stream, indent=2)
        stream.write("\n")
    with open(os.path.join(ROOT, "catalog.json"), "w", encoding="utf-8", newline="\n") as stream:
        json.dump({"schema": 2, "name": "AlexP50 BMW Apps", "components": components}, stream, indent=2)
        stream.write("\n")
    with open(os.path.join(ROOT, "mgu-store.json"), "w", encoding="utf-8", newline="\n") as stream:
        json.dump({"apps": apps_meta}, stream, indent=2)
        stream.write("\n")

    notes = ["# AlexP50 BMW iDrive 7 apps", "", "## Applications", *app_notes, "", "## Required tools", *tool_notes, ""]
    with open(os.path.join(ROOT, "release_notes.md"), "w", encoding="utf-8", newline="\n") as stream:
        stream.write("\n".join(notes))

    tag = next_tag()
    print(f"Prepared {tag}: {len(app_notes)} apps, {len(tool_notes)} required tool(s)")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as stream:
            stream.write(f"tag={tag}\n")
            stream.write(f"title=AlexP50 BMW Apps {tag}\n")


if __name__ == "__main__":
    main()
