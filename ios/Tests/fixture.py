"""Exercise the bundled iPhone client against a disposable first-party HTTPS site."""
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import ssl
import sys
import time
from urllib.parse import parse_qs, urlsplit

temp = Path(sys.argv[1])
tests = Path(__file__).resolve().parent
public = tests.parents[1] / "shendu" / "public"
if not (public / "ui" / "shadcn.js").is_file():
    raise RuntimeError("Build the website assets for the simulator fixture first")
page = (public / "index.html").read_text(encoding="utf8").replace(
    "</body>", '<script type="module" src="/review-smoke.js"></script></body>'
).encode()
user = {"id": "00000000-0000-4000-8000-000000000201", "displayName": "示例"}
records = []
examples = ["绕着公园散步半小时。", "睡前读完一章。", "整理了书桌。"]
for index in range(75):
    result = examples[index % len(examples)]
    day = (date(2026, 12, 12) - timedelta(days=index)).isoformat()
    records.append({
        "id": f"00000000-0000-4000-8000-{index+1:012d}", "user_id": user["id"], "type": "daily",
        "period": day, "status": "verified", "title": day, "version": 1,
        "data": {"action": result, "verifyDate": day, "answers": {}},
        "verification": {"result": result, "adjustment": "继续保持。"},
        "updated_at": day + "T10:00:00Z", "verified_at": day + "T10:00:00Z",
    })
# The real-tap run needs a single overdue verification. No fixture
# endpoint persists a submission.
pending = {
    "id": "00000000-0000-4000-8000-000000000101", "user_id": user["id"], "type": "daily",
    "period": "2025-04-01", "title": "2025-04-01", "status": "completed", "version": 1,
    "data": {"action": "晚饭后去公园散步二十分钟。", "verifyDate": "2025-04-02", "answers": {}},
    "updated_at": "2025-04-01T10:00:00Z", "completed_at": "2025-04-01T10:00:00Z",
}
# Put all three status labels in the first screen of the visual test,
# without changing the 75 verified days or the real-tap fixture.
history_examples = [
    {**pending, "id": "00000000-0000-4000-8000-000000000103", "status": "draft",
     "period": "2026-12-14", "title": "2026-12-14", "completed_at": None,
     "updated_at": "2026-12-14T10:00:00Z", "data": {"action": "写下今天想到的两个问题。", "answers": {}}},
    {**pending, "period": "2026-12-13", "title": "2026-12-13", "completed_at": "2026-12-13T10:00:00Z",
     "updated_at": "2026-12-13T10:00:00Z", "data": {"action": "给阳台上的花浇水。", "verifyDate": "2026-12-14", "answers": {}}},
]
api = {
    "/api/auth/state": {"user": user},
    "/api/me": {"user": user, "stage": {"metrics": []}, "theme": {"reduceMotion": False, "glassOpacity": 42}},
    "/api/records": {"records": records},
    "/api/stats": {"week": 1, "pending": 0, "total": len(records)},
    "/api/finance/storage": {"configured": False, "config": None},
    "/api/finance": {"entries": [], "summary": {"count": 0}, "categories": [],
                     "day": {"state": "empty"}, "expenseCategoryTotals": [], "nextCursor": None},
    "/api/date-marks": {"entries": [
        {"id": records[i]["id"], "kind": "anniversary", "title": title, "date": day,
         "calendar": "solar", "repeat": "yearly", "avatar": "daily"}
        for i, (title, day) in enumerate([
            ("第一次登山", "2020-03-21"), ("搬进新家", "2022-06-18"),
            ("毕业纪念日", "2019-07-05"), ("开始写日记", "2024-10-12"),
        ])
    ], "revision": 1},
}


def month_ledger(month):
    # Match the simulator's requested month even after the test dates roll over.
    entries = [
        {"id": f"00000000-0000-4000-8000-{300 + day:012d}", "date": f"{month}-{day:02d}",
         "kind": kind, "categoryId": category, "purpose": purpose, "amountCents": cents,
         "version": 1, "receiptIds": []}
        for day, kind, category, purpose, cents in [
            (12, "expense", "food", "晚餐", 7200),
            (11, "income", "other-income", "稿费", 60000),
            (10, "expense", "food", "午餐", 2800),
            (9, "income", "other-income", "稿费", 40000),
        ]
    ]
    return {**api["/api/finance"], "entries": entries,
            "categories": [{"id": "food", "kind": "expense", "name": "餐饮"},
                           {"id": "other-income", "kind": "income", "name": "其他收入"}],
            "expenseCategoryTotals": [{"categoryId": "food", "name": "餐饮", "cents": 10000}],
            "summary": {"count": len(entries), "expenseCents": 10000, "netExpenseCents": 10000,
                        "incomeCents": 100000, "refundCents": 0, "balanceCents": 90000}}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 45

    def handle(self):
        # Speculative connections may be dropped before sending any HTTP.
        # Reject failed handshakes here, before entering the request handler.
        try:
            self.connection.do_handshake()
        except (ConnectionError, ssl.SSLError, TimeoutError):
            return
        super().handle()

    def do_PUT(self):
        # Only the simulator's single draft tap is accepted. No account data
        # is persisted and no completion, deletion or verification is handled.
        if self.path != "/api/records" or not (temp / "tap-test").exists():
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 65536:
            self.send_error(400)
            return
        draft = json.loads(self.rfile.read(length))
        if draft.get("type") != "daily" or draft.get("status", "draft") != "draft":
            self.send_error(400)
            return
        draft.update(id="00000000-0000-4000-8000-000000000102", status="draft",
                     version=1, updated_at="2026-12-14T10:00:00Z")
        body = json.dumps({"record": draft}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/":
            body, mime = page, "text/html; charset=utf-8"
            if (temp / "tap-test").exists():
                body = page.replace(b"/review-smoke.js", b"/tap-probe.js")
            elif (temp / "smooth").exists():
                # Also check the entry names and viewport of previous servers.
                body = page.replace(b"/desktop.js", b"/app.js").replace(
                    b"width=1200", b"width=device-width,initial-scale=1,viewport-fit=cover"
                ).replace(b"</head>", b'<link rel="stylesheet" href="/mobile-ui.css?v=old"></head>')
        elif path == "/api/records" and (temp / "tap-test").exists():
            body, mime = json.dumps({"records": [*records, pending]}).encode(), "application/json"
        elif path == "/api/records":
            body, mime = json.dumps({"records": [*history_examples, *records]}).encode(), "application/json"
        elif path == "/api/finance" and not (temp / "tap-test").exists():
            month = parse_qs(urlsplit(self.path).query).get("month")
            body, mime = json.dumps(month_ledger(month[0]) if month else api[path]).encode(), "application/json"
        elif path in api:
            body, mime = json.dumps(api[path]).encode(), "application/json"
        elif path == "/review-smoke.js":
            body, mime = (tests / "review-smoke.js").read_bytes(), "text/javascript"
        elif path == "/expire-cache-session":
            body, mime = b"done", "text/plain"
        elif path == "/tap-probe.js" and (temp / "tap-test").exists():
            body, mime = (tests / "TapTests" / "tap-probe.js").read_bytes(), "text/javascript"
        elif path == "/tap-contact" and (temp / "tap-test").exists():
            body, mime = b"done", "text/plain"
        elif path == "/tap-ready" and (temp / "tap-test").exists():
            query = parse_qs(urlsplit(self.path).query)
            self.server.tap_target = {"index": int(query["index"][0]), "x": float(query["x"][0]),
                                      "y": float(query["y"][0])}
            body, mime = b"done", "text/plain"
        elif path == "/tap-target" and (temp / "tap-test").exists():
            # Only the host writes .done after simctl has saved the PNG.
            # The first moving frame can be much earlier than that on CI.
            status = {"passed": (temp / "tap-passed").exists(), "failed": (temp / "failed").exists(),
                      "completedDrags": [p.stem.removeprefix("capture-") for p in temp.glob("capture-drag-*.done")]}
            body, mime = json.dumps({**status, **self.server.tap_target}).encode(), "application/json"
        elif path in ("/capture-reminder", "/capture-overview", "/capture-overview-dark",
                      "/capture-recaps", "/capture-recaps-dark", "/capture-history",
                      "/capture-finance-dark", "/capture-finance",
                      "/capture-history-dark", "/capture-anniversaries", "/capture-anniversaries-dark",
                      "/capture-avatars", "/capture-avatars-dark", "/capture-review-dark",
                      "/capture-editor-dark", "/capture-editor", "/capture-back-scrolled",
                      "/capture-review", "/capture-chapters", "/capture-verification",
                      "/capture-verify-input", "/capture-verify-next", "/capture-writing", "/capture-restored",
                      "/capture-keep-editing", "/capture-drag-locked", "/capture-drag-editable",
                      "/capture-drag-writing-up", "/capture-drag-writing-down"):
            if (temp / "screenshots").exists():
                stage = temp / path[1:]
                stage.touch()
                # A busy simulator can pause for more than a minute during
                # simctl io or the appearance switch. Never advance the page
                # until the host has written this exact screenshot.
                done = stage.with_suffix(".done")
                deadline = time.monotonic() + 120
                while not done.exists():
                    if time.monotonic() >= deadline:
                        (temp / "failed").touch()
                        self.send_error(504, "Simulator did not finish " + stage.name)
                        return
                    time.sleep(0.1)
            body, mime = b"done", "text/plain"
        elif path in ("/app.js", "/desktop.js", "/glass-motion.js", "/mobile-ui.css"):
            # These resources would attach a second app or its legacy UI.
            (temp / "failed").touch()
            self.send_error(409)
            return
        elif path in ("/smooth", "/original", "/failed", "/tap-passed"):
            (temp / path[1:]).touch()
            body, mime = b"done", "text/plain"
        else:
            file = (public / path.lstrip("/")).resolve()
            if not file.is_relative_to(public) or not file.is_file():
                self.send_error(404)
                return
            body = file.read_bytes()
            mime = "text/javascript" if file.suffix == ".js" else mimetypes.guess_type(file.name)[0]
        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if path == "/expire-cache-session":
            self.send_header("Set-Cookie", "shendu_session=; Path=/; Secure; HttpOnly; Max-Age=0")
        if path == "/":
            self.send_header("Set-Cookie", "shendu_session=simulator-only; Path=/; Secure; HttpOnly; Max-Age=3600")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                             "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:")
        self.end_headers()
        self.wfile.write(body)

    def log_request(self, code="-", size="-"):
        if code != 200 or self.path.startswith(("/smooth", "/original", "/failed", "/capture-", "/tap-passed", "/tap-ready", "/tap-probe", "/tap-contact")):
            super().log_request(code, size)


ThreadingHTTPServer.request_queue_size = 128
server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.tap_target = {}
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(temp / "cert.pem", temp / "key.pem")
# Let each worker handle its own TLS handshake. An idle WebKit preconnect
# must not block the simulator's control requests in the accept loop.
server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
(temp / "port").write_text(str(server.server_port))
server.serve_forever()
