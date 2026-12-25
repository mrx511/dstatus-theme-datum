#!/usr/bin/env python3
"""IP-quality aggregate server (panel host, loopback only, behind nginx /ipq/).
GET  /ipq/nodes.json  -> aggregate JSON, CORS *
POST /ipq/report      -> {node, checkedAt, ipv4, ipv6}, header X-IPQ-Token
Sanitizes again server-side (ip/coordinate keys removed), atomic write.
"""
import json, os, re, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.environ.get("IPQ_AGG_DIR", "/opt/ip-quality/agg")
DATA = os.path.join(BASE, "nodes.json")
TOKEN_FILE = os.path.join(BASE, "token")
CODES_FILE = os.path.join(BASE, "codes.json")
PORT = 18099
NODES = set(filter(None, os.environ.get("IPQ_NODES", "节点A,节点B").split(",")))  # 改成你自己的节点名白名单（与面板节点名一致）
BAD_KEY = re.compile(r"^(ip|lat|lon|latitude|longitude|coordinates?|coord|mapUrl)$", re.I)
LOCK = threading.Lock()

def sanitize(x):
    if isinstance(x, dict):
        return {k: sanitize(v) for k, v in x.items() if not BAD_KEY.match(k) and k != "imageUrl"}
    if isinstance(x, list):
        return [sanitize(v) for v in x]
    return x

def load():
    try:
        with open(DATA) as f: d = json.load(f)
        if isinstance(d.get("nodes"), dict): return d
    except Exception: pass
    return {"generatedAt": 0, "nodes": {}}

def save(d):
    tmp = DATA + ".tmp"
    with open(tmp, "w") as f: json.dump(d, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, DATA)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path.split("?")[0] == "/ipq/bootstrap":
            # one-time code -> shared token (code generated on panel, single use, short expiry)
            from urllib.parse import urlparse, parse_qs
            code = parse_qs(urlparse(self.path).query).get("code", [""])[0]
            with LOCK:
                try: codes = json.load(open(CODES_FILE))
                except Exception: codes = {}
                exp = codes.pop(code, None)
                try:
                    with open(CODES_FILE, "w") as f: json.dump(codes, f)
                    os.chmod(CODES_FILE, 0o600)
                except Exception: pass
            if not exp or exp < time.time():
                return self._send(403, {"error": "forbidden"})
            try: token = open(TOKEN_FILE).read().strip()
            except Exception: token = ""
            if not token: return self._send(500, {"error": "no token"})
            body = token.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body)
        elif self.path.split("?")[0] == "/ipq/ip.sh.gz":
            try: token = open(TOKEN_FILE).read().strip()
            except Exception: token = ""
            if not token or self.headers.get("X-IPQ-Token", "") != token:
                return self._send(403, {"error": "forbidden"})
            try: body = open(os.path.join(BASE, "ip.sh.gz"), "rb").read()
            except Exception: return self._send(404, {"error": "not found"})
            self.send_response(200)
            self.send_header("Content-Type", "application/gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body)
        elif self.path.split("?")[0] == "/ipq/nodes.json":
            with LOCK: d = load()
            body = json.dumps(d, ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body)
        else: self._send(404, {"error": "not found"})
    def do_HEAD(self):
        if self.path.split("?")[0] == "/ipq/nodes.json":
            with LOCK: body = json.dumps(load(), ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
        else:
            self.send_response(404); self.end_headers()
    def do_POST(self):
        if self.path.split("?")[0] != "/ipq/report": return self._send(404, {"error": "not found"})
        try: token = open(TOKEN_FILE).read().strip()
        except Exception: token = ""
        if not token or self.headers.get("X-IPQ-Token", "") != token:
            return self._send(403, {"error": "forbidden"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            if n <= 0 or n > 2_000_000: raise ValueError("size")
            p = json.loads(self.rfile.read(n))
            node = p["node"]; assert node in NODES
            checked = int(p.get("checkedAt") or time.time())
            v4, v6 = p.get("ipv4"), p.get("ipv6")
            assert v4 is None or isinstance(v4, dict)
            assert v6 is None or isinstance(v6, dict)
            assert v4 is not None or v6 is not None
        except Exception as e:
            return self._send(400, {"error": "bad payload: %s" % type(e).__name__})
        with LOCK:
            d = load()
            d["nodes"][node] = {"checkedAt": checked,
                                "ipv4": sanitize(v4) if v4 else None,
                                "ipv6": sanitize(v6) if v6 else None}
            d["generatedAt"] = int(time.time())
            save(d)
        self._send(200, {"ok": True, "node": node})

if __name__ == "__main__":
    os.makedirs(BASE, exist_ok=True)
    if not os.path.exists(DATA): save({"generatedAt": int(time.time()), "nodes": {}})
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
