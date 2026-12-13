"""Temporary local HTTPS page exercising the complete iPhone app in Simulator."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ssl
import sys

temp = Path(sys.argv[1])
public = Path(__file__).resolve().parents[2] / "shendu" / "public"
# No live user address or app account. Serve the real mobile styles over loopback.
page = """<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/mobile-ui.css">
<link rel="stylesheet" href="/phone-palettes.css">
<style>
body { margin:0; font-family:system-ui; color:#163a3a; }
main { padding:calc(38px + env(safe-area-inset-top)) 24px; }
article { margin:16px 0; border-radius:24px; padding:22px; background:#ffffffa0; border:1px solid white;
  -webkit-backdrop-filter:var(--m-glass-blur,blur(20px));backdrop-filter:var(--m-glass-blur,blur(20px)) }
</style>
<body class="sd-surface"><div id="app"><main class="overview-page">
<h1>慎独</h1><article>回看今天的记录</article><article>明日行动</article></main></div>
<script>
window.addEventListener('load', () => {
  const active = !!document.getElementById('shendu-fluid');
  const persisted = document.cookie.includes('test_session=local');
  document.cookie='test_session=local; Path=/; Max-Age=600; Secure; SameSite=Strict';
  const paint = getComputedStyle(document.querySelector('article'));
  const blur = paint.backdropFilter || paint.webkitBackdropFilter;
  if (active && blur === 'none') fetch('/smooth');
  if (!active && persisted && blur !== 'none') fetch('/original');
});
</script>
</body></html>""".encode()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            body, mime = page, "text/html; charset=utf-8"
        elif self.path in ("/mobile-ui.css", "/phone-palettes.css"):
            body, mime = (public / self.path[1:]).read_bytes(), "text/css"
        elif self.path in ("/smooth", "/original"):
            (temp / self.path[1:]).touch()
            body, mime = b"done", "text/plain"
        else:
            self.send_response(204)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(temp / "cert.pem", temp / "key.pem")
server.socket = context.wrap_socket(server.socket, server_side=True)
(temp / "port").write_text(str(server.server_port))
server.serve_forever()
