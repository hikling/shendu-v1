"""Run the real mobile front end with a synthetic account over loopback HTTPS."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import ssl
import sys
from urllib.parse import urlsplit

temp = Path(sys.argv[1])
tests = Path(__file__).resolve().parent
public = tests.parents[1] / "shendu" / "public"
if not (public / "ui" / "shadcn.js").is_file():
    raise RuntimeError("Build the website assets for the simulator fixture first")
page = (public / "index.html").read_text(encoding="utf8").replace(
    "</body>", '<script type="module" src="/review-smoke.js"></script></body>'
).encode()
user = {"id": 1, "displayName": "示例"}
records = []
for index, result in enumerate(["绕着公园散步半小时。", "睡前读完一章。", "整理了书桌。"]):
    day = f"2026-12-{12-index:02d}"
    records.append({
        "id": f"00000000-0000-4000-8000-{index+1:012d}", "type": "daily",
        "period": day, "status": "verified", "title": day, "version": 1,
        "data": {"action": result, "verifyDate": day, "answers": {}},
        "verification": {"result": result, "adjustment": "继续保持。"},
        "updated_at": day + "T10:00:00Z", "verified_at": day + "T10:00:00Z",
    })
api = {
    "/api/auth/state": {"user": user},
    "/api/me": {"user": user, "stage": {"metrics": []}, "theme": {"reduceMotion": False, "glassOpacity": 42}},
    "/api/records": {"records": records},
    "/api/stats": {"week": 1, "pending": 0, "total": len(records)},
    "/api/date-marks": {"entries": [], "revision": 1},
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/":
            body, mime = page, "text/html; charset=utf-8"
        elif path in api:
            body, mime = json.dumps(api[path]).encode(), "application/json"
        elif path == "/review-smoke.js":
            body, mime = (tests / "review-smoke.js").read_bytes(), "text/javascript"
        elif path in ("/smooth", "/original", "/failed"):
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
        if path == "/":
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
                             "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:")
        self.end_headers()
        self.wfile.write(body)

    def log_request(self, code="-", size="-"):
        if code != 200 or self.path.startswith(("/smooth", "/original", "/failed")):
            super().log_request(code, size)


ThreadingHTTPServer.request_queue_size = 128
server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(temp / "cert.pem", temp / "key.pem")
server.socket = context.wrap_socket(server.socket, server_side=True)
(temp / "port").write_text(str(server.server_port))
server.serve_forever()
