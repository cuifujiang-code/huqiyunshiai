#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
docx 公式 LaTeX 提取服务（HTTP）

供 Node 后端调用：POST /extract  body = docx 二进制
返回 JSON: { "map": { "word/media/image10.wmf": "\\frac{1}{z}", ... }, "stats": {...} }

只依赖标准库 + mtef_pkg（已内置解析器），零第三方依赖。
"""
import io
import json
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)
sys.path.insert(0, os.path.join(BASE, 'mtef_pkg_parent'))

from formula_latex import extract_latex_map  # noqa: E402

PORT = int(os.environ.get('FORMULA_LATEX_PORT', '8801'))
MAX_BODY = 80 * 1024 * 1024   # 80MB 上限


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _send(self, code, payload, ctype='application/json; charset=utf-8'):
        body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith('/health'):
            self._send(200, {'ok': True, 'port': PORT})
        else:
            self._send(404, {'error': 'not found'})

    def do_POST(self):
        if not self.path.startswith('/extract'):
            self._send(404, {'error': 'not found'})
            return
        try:
            n = int(self.headers.get('Content-Length', '0'))
            if n <= 0 or n > MAX_BODY:
                self._send(400, {'error': 'invalid content-length', 'len': n})
                return
            raw = self.rfile.read(n)
            mp, st = extract_latex_map(raw)
            self._send(200, {'map': mp, 'stats': st})
        except Exception as e:
            self._send(500, {
                'error': str(e),
                'trace': traceback.format_exc()[-1200:],
            })

    def log_message(self, fmt, *args):
        # 静默常规日志，避免刷屏
        pass


if __name__ == '__main__':
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    srv.daemon_threads = True
    print(f'[formula-latex] listening on 127.0.0.1:{PORT}', flush=True)
    srv.serve_forever()
