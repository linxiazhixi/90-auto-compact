"""Exercise the installed package against an isolated Magpie and local upstreams."""

import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True)
    parser.add_argument("--bun", required=True)
    args = parser.parse_args()
    project = Path(__file__).resolve().parents[1]
    root = Path(tempfile.mkdtemp(prefix="magpie-api95-validation-"))
    binary_dir = root / "bin"
    binary_dir.mkdir()
    binary = binary_dir / ("magpie.exe" if os.name == "nt" else "magpie")
    # A portable install beside its real data folder ignores XDG isolation.
    shutil.copy2(args.binary, binary)
    env = os.environ.copy()
    env.update(
        HOME=str(root / "home"),
        USERPROFILE=str(root / "home"),
        APPDATA=str(root / "roaming"),
        LOCALAPPDATA=str(root / "local"),
        XDG_CONFIG_HOME=str(root / "config"),
        XDG_CACHE_HOME=str(root / "cache"),
        XDG_DATA_HOME=str(root / "data"),
        CODEX_HOME=str(root / "home" / ".codex"),
        MAGPIE_BUN=str(Path(args.bun).resolve()),
        MAGPIE_NO_ACCOUNTS="1",
        MAGPIE_PLUGIN_MARKET="off",
    )
    (root / "home").mkdir()
    config = root / "config" / "magpie"
    config.mkdir(parents=True)
    captured = []
    checks = []

    class Upstream(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"data":[{"id":"test-model"}]}')

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            captured.append(body)
            index = len(captured)
            if body.get("client_metadata", {}).get("fixture_failure"):
                self.send_response(499)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"error":{"code":"fixture_cancelled","message":"fixture cancellation"}}')
                return
            reply = {
                "id": f"resp_{index}",
                "object": "response",
                "status": "completed",
                "model": body["model"],
                "output": [{
                    "id": f"msg_{index}",
                    "type": "message",
                    "role": "assistant",
                    "status": "completed",
                    "content": [{"type": "output_text", "text": "OK", "annotations": []}],
                }],
                "usage": {"input_tokens": 10, "output_tokens": 2, "total_tokens": 12},
            }
            if body.get("client_metadata", {}).get("fixture_tool"):
                tool_count = body["client_metadata"]["fixture_tool"]
                reply["output"] = [{"type": "function_call", "call_id": f"fixture-lookup-{n}",
                                    "name": "lookup", "arguments": "{}"} for n in range(int(tool_count))]
                if body["client_metadata"].get("fixture_answer"):
                    reply["output"].append({"type":"message", "role":"assistant", "phase":"final_answer",
                                            "content":[{"type":"output_text", "text":"Final answer"}]})
            if body.get("client_metadata", {}).get("fixture_blank"):
                reply["output"] = [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": " "}]}]
            self.send_response(200)
            if body.get("stream"):
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                event = {"type": "response.completed", "response": reply}
                self.wfile.write(
                    ("event: response.completed\ndata: " + json.dumps(event) + "\n\n").encode()
                )
            else:
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())

    upstreams = [ThreadingHTTPServer(("127.0.0.1", 0), Upstream) for _ in range(4)]
    for upstream in upstreams:
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
    origins = [f"http://127.0.0.1:{upstream.server_port}" for upstream in upstreams]
    origin = origins[0]
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        gateway_port = probe.getsockname()[1]
    env["MAGPIE_ADDR"] = f"127.0.0.1:{gateway_port}"
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        panel_port = probe.getsockname()[1]
    gateway_url = f"http://127.0.0.1:{gateway_port}"
    http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def cli(*words):
        result = subprocess.run(
            [str(binary), *words], cwd=root, env=env,
            capture_output=True, text=True, encoding="utf8", timeout=40,
        )
        if result.returncode:
            raise RuntimeError(result.stdout + result.stderr)
        return result.stdout

    report = {"root": str(root), "checks": checks, "upstream": "local mock only"}
    gateway = None
    log = (root / "host.log").open("w", encoding="utf8")
    try:
        data = cli("data")
        assert str(config).lower() in data.lower(), data
        report["magpieVersion"] = cli("--version").strip()
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        packed = subprocess.run(
            [npm, "pack", "--ignore-scripts", "--json", "--pack-destination", str(root)],
            cwd=project, capture_output=True, text=True, encoding="utf8", timeout=40,
        )
        assert packed.returncode == 0, packed.stderr
        archive = root / json.loads(packed.stdout)[0]["filename"]
        import tarfile
        with tarfile.open(archive) as tar:
            tar.extractall(root, filter="data")
        installed = str(root / "package")
        cli("plugin", "add", installed)
        loaded = json.loads(cli("plugin", "list", "--json"))
        assert loaded["middleware"][installed]["failures"] == 0, loaded
        assert loaded["middleware"][installed]["hooks"] == ["onRequest", "onProvider", "onEvent", "onResponse"]
        options = {
            # Override only the network origin. Enablement, capacity and limit
            # must come from the package/runtime defaults under test.
            "apiUrls": origins,
            "panelPort": panel_port,
        }
        cli("plugin", "options", installed, json.dumps(options))
        codex_home = root / "home" / ".codex"
        (codex_home / "sessions").mkdir(parents=True)
        catalog = sqlite3.connect(codex_home / "state_5.sqlite")
        catalog.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, rollout_path TEXT)")
        for session in ["A", "B", "C"]:
            rollout = codex_home / "sessions" / f"rollout-{session}.jsonl"
            rollout.write_text("", encoding="utf8")
            catalog.execute("INSERT INTO threads VALUES (?, ?, ?)", (
                session, f"Test session {session}", str(rollout)
            ))
        catalog.commit()
        (config / "providers.json").write_text(json.dumps({
            "noAutoGroups": True,
            "providers": [
                *[{"id": provider, "name": f"Mock {provider}", "key": "test-only",
                   "responses": mock_origin + "/v1", "baseAPI": "responses", "models": ["test-model"]}
                  for provider, mock_origin in zip(["primary", "omniai", "apikey-casa", "chatflowsai"], origins)],
                # localhost and 127.0.0.1 share a server but have different origins.
                {"id": "other", "name": "Mock unrelated", "key": "test-only",
                 "responses": origin.replace("127.0.0.1", "localhost") + "/v1",
                 "baseAPI": "responses", "models": ["test-model"]},
            ],
        }), encoding="utf8")
        (config / "settings.json").write_text(
            json.dumps({"proxy": "direct", "stats": False}), encoding="utf8"
        )
        gateway = subprocess.Popen(
            [str(binary), "serve"], cwd=root, env=env,
            stdin=subprocess.DEVNULL, stdout=log, stderr=log,
        )
        for _ in range(100):
            if gateway.poll() is not None:
                raise RuntimeError((root / "host.log").read_text(encoding="utf8"))
            try:
                with http.open(gateway_url, timeout=0.5):
                    break
            except (OSError, urllib.error.URLError):
                time.sleep(0.1)
        else:
            raise RuntimeError("Isolated gateway did not start")

        def send(name, rounds, session, stream=False, model="primary/test-model",
                 compact=False, expected=12, tool=False, window="same-window", report_check=True,
                 failure=False, blank=False, answer=False):
            history = []
            for i in range(rounds - 1):
                history.extend([
                    {"role": "user", "content": f"Question {i}"},
                    {"role": "assistant", "content": f"Answer {i}"},
                ])
            history.append({
                "role": "user",
                "content": "You are performing a CONTEXT CHECKPOINT COMPACTION." if compact else "Continue",
            })
            body = {
                "model": model, "stream": stream, "input": history,
                "prompt_cache_key": session,
                "client_metadata": {"x-codex-window-id": window, "thread_id": session},
            }
            if tool:
                body["client_metadata"]["fixture_tool"] = int(tool)
            if answer:
                body["client_metadata"]["fixture_answer"] = True
            if failure:
                body["client_metadata"]["fixture_failure"] = True
            if blank:
                body["client_metadata"]["fixture_blank"] = True
            request = urllib.request.Request(
                gateway_url + "/v1/responses",
                data=json.dumps(body).encode(),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": "Bearer magpie-codex",
                    "User-Agent": "codex_cli_rs/api95-validation",
                    "session_id": session,
                },
            )
            before = len(captured)
            try:
                with http.open(request, timeout=20) as response:
                    raw = response.read().decode()
            except urllib.error.HTTPError as error:
                if not failure:
                    raise
                assert error.code >= 400
                checks.append({"name": name, "status": error.code})
                return
            if stream:
                events = [json.loads(line[6:]) for line in raw.splitlines() if line.startswith("data: {")]
                reply = next(e["response"] for e in events if e.get("type") == "response.completed")
            else:
                reply = json.loads(raw)
            assert reply["usage"]["total_tokens"] == expected, (name, reply)
            assert reply["usage"]["input_tokens"] == 10, name
            assert reply["usage"]["output_tokens"] == 2, name
            assert len(captured) == before + 1, (name, "unexpected upstream attempts")
            assert captured[-1]["input"] == history, (name, "history was modified")
            assert captured[-1].get("client_metadata", {}).get("x-codex-window-id") == window
            assert "__magpie_90_auto_compact" not in captured[-1], "Private marker leaked to upstream"
            if blank:
                assert "x_magpie_xingchi_progress" not in reply["usage"]
            elif not compact and not model.startswith("other/"):
                assert reply["usage"]["x_magpie_xingchi_progress"]["rounds"] == rounds, (name, reply)
            if report_check:
                checks.append({"name": name, "rounds": rounds, "totalTokens": expected})
            return reply

        for n in range(1, 51):
            send("A-channel success", n, "A", report_check=n == 50)
        send("Cancelled OmniAI request is not counted", 1, "A", model="omniai/test-model", failure=True)
        send("Blank OmniAI response is not counted", 1, "A", model="omniai/test-model", blank=True)
        for n in range(1, 31):
            send("B-channel success", n, "A", model="omniai/test-model", report_check=n in (1, 30))
        send("Switch back to A resumes at 51", 51, "A")
        for n in range(52, 90):
            send("A before boundary", n, "A", report_check=n == 89)
        send("A at 90 streaming", 90, "A", stream=True, expected=10000000)
        # Exercise the real Bun completion hook and local dashboard service.
        panel_url = f"http://127.0.0.1:{panel_port}/"
        import re
        with http.open(panel_url, timeout=5) as response:
            panel_html = response.read().decode()
        token = re.search(r'let token = "([0-9a-f]+)"', panel_html).group(1)
        try:
            http.open(panel_url + "api/sessions", timeout=5)
            raise AssertionError("Panel API allowed a request without its token")
        except urllib.error.HTTPError as error:
            assert error.code == 403
        try:
            http.open(urllib.request.Request(
                panel_url + "api/sessions",
                headers={"Authorization": f"Bearer {token}", "Origin": "https://unrelated.example"},
            ), timeout=5)
            raise AssertionError("Panel API allowed an unrelated website origin")
        except urllib.error.HTTPError as error:
            assert error.code == 403

        def panel_snapshot():
            request = urllib.request.Request(
                panel_url + "api/sessions",
                headers={"Authorization": f"Bearer {token}"},
            )
            with http.open(request, timeout=5) as response:
                return json.loads(response.read())

        def wait_panel(predicate):
            for _ in range(40):
                snapshot = panel_snapshot()
                if predicate(snapshot):
                    return snapshot
                time.sleep(0.1)
            raise AssertionError(("Panel state did not converge", snapshot))

        snapshot = wait_panel(lambda s: len(s["sessions"]) == 2)
        assert {s["siteId"]: s["rounds"] for s in snapshot["sessions"]} == {"xingchi":90, "omniai":30}, snapshot
        checks.append({"name": "Real native hooks populate per-site successful request counts"})
        send("Compaction request excluded", 90, "A", compact=True)
        send("New context resets", 1, "A", window="new-window")
        send("Unrelated origin skipped", 1, "C", model="other/test-model")
        for site_id in ["apikey-casa", "chatflowsai"]:
            for n in range(1,90):
                send(f"{site_id} success", n, "A", model=f"{site_id}/test-model", report_check=n in (1,89))
            send(f"{site_id} tool at 90 defers signal", 90, "A", model=f"{site_id}/test-model", tool=True)
            send(f"{site_id} final at 91 signals", 91, "A", model=f"{site_id}/test-model", expected=10000000)
        snapshot = wait_panel(lambda s: len(s["sessions"]) == 4 and
                              any(r["siteId"] == "chatflowsai" and r["rounds"] == 91 for r in s["sessions"]))
        assert {s["siteId"]: s["rounds"] for s in snapshot["sessions"]} == {
            "xingchi":1, "omniai":30, "apikey-casa":91, "chatflowsai":91,
        }, snapshot
        checks.append({"name": "Four independent site rows for the same conversation"})

        for provider in ["primary", "omniai", "apikey-casa", "chatflowsai"]:
            window = f"weighted-{provider}"
            model = f"{provider}/test-model"
            send(f"{provider}: three tool calls add three", 3, "A", model=model, tool=3, window=window, stream=True)
            send(f"{provider}: final text adds one, total four", 4, "A", model=model, window=window)
            send(f"{provider}: combined three calls plus answer add four", 8, "A",
                 model=model, tool=3, answer=True, window=window)
        # Return the panel to the original windows before its remaining actions.
        send("Return Xingchi to its prior window", 2, "A", window="new-window")
        send("Return OmniAI to its prior window", 31, "A", model="omniai/test-model")

        def mutate_panel(path, method):
            request = urllib.request.Request(panel_url + path, method=method,
                headers={"Authorization": f"Bearer {token}"})
            with http.open(request, timeout=5) as response:
                return json.loads(response.read())

        assert mutate_panel("api/sessions/omniai/A", "DELETE") == {"removed": 1}
        wait_panel(lambda s: len(s["sessions"]) == 3)
        send("Removed OmniAI row resumes at 32", 32, "A", model="omniai/test-model")
        snapshot = wait_panel(lambda s: len(s["sessions"]) == 4 and
                              any(r["siteId"] == "omniai" and r["rounds"] == 32 for r in s["sessions"]))
        assert next(s["rounds"] for s in snapshot["sessions"] if s["siteId"] == "omniai") == 32
        for n in range(33, 90):
            send("OmniAI approaches its own threshold", n, "A", model="omniai/test-model", report_check=n == 89)
        send("OmniAI signals at its own 90", 90, "A", model="omniai/test-model", expected=10000000)
        send("Unknown local session stays pending", 1, "unknown-fixture")
        wait_panel(lambda s: s["pending"] == 1)
        assert mutate_panel("api/sessions/cleanup", "POST") == {"removed": 1}
        snapshot = wait_panel(lambda s: s["pending"] == 0)
        assert len(snapshot["sessions"]) == 4, snapshot
        checks.append({"name": "Cleanup removes pending orphan and keeps four active site rows"})
        trash = config / "trash" / "sessions" / "codex" / "fixture-deleted-A"
        trash.mkdir(parents=True)
        (trash / "session.json").write_text(
            json.dumps({"agent": "codex", "id": "A"}), encoding="utf8"
        )
        wait_panel(lambda s: len(s["sessions"]) == 0)
        checks.append({"name": "Magpie trash removes panel row"})
        catalog.close()
        report["windowMetadataForwardedToMock"] = True
        report["panelAccessChecks"] = "token required; unrelated website origins rejected"
        report["success"] = True
    except Exception as error:
        report["success"] = False
        report["error"] = repr(error)
        raise
    finally:
        if gateway and gateway.poll() is None:
            gateway.terminate()
            try:
                gateway.wait(timeout=5)
            except subprocess.TimeoutExpired:
                gateway.kill()
                gateway.wait(timeout=5)
        for upstream in upstreams:
            upstream.shutdown()
            upstream.server_close()
        log.close()
        evidence = project / "evidence"
        evidence.mkdir(exist_ok=True)
        (evidence / "isolated-host-report.json").write_text(
            json.dumps(report, indent=2), encoding="utf8"
        )
        shutil.copy2(root / "host.log", evidence / "isolated-host.log")
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
