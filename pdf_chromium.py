"""Print an in-memory document over a private Chromium DevTools pipe (Linux)."""
import base64
import json
import math
import os
import select
import shutil
import signal
import subprocess
import tempfile
import time


class PdfRenderError(RuntimeError):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


_UNAVAILABLE = "Не удалось подготовить PDF. Попробуйте позже или сообщите администратору."
_MAX_PDF = 32 * 1024 * 1024


def executable():
    configured = os.environ.get("EGE_PDF_CHROMIUM")
    names = [configured] if configured else ["google-chrome-stable", "google-chrome", "chromium", "chromium-headless-shell"]
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    raise PdfRenderError("Для скачивания PDF администратору нужно установить браузер печати на сервере.")


class _DevTools:
    def __init__(self, proc, deadline):
        self.reader = proc.stdout.fileno()
        self.writer = proc.stdin.fileno()
        self.deadline = deadline
        self.buffer = bytearray()
        self.number = 0
        os.set_blocking(self.writer, False)

    def wait(self, read=False):
        remaining = self.deadline - time.monotonic()
        if remaining > 0:
            poll = select.poll()
            poll.register(self.reader if read else self.writer, select.POLLIN if read else select.POLLOUT)
            if poll.poll(math.ceil(remaining * 1000)):
                return
        raise PdfRenderError("Подготовка PDF заняла слишком много времени. Попробуйте подборку меньшего размера.")

    def call(self, method, params=None, session=None):
        self.number += 1
        request = {"id": self.number, "method": method, "params": params or {}}
        if session:
            request["sessionId"] = session
        data = memoryview(json.dumps(request, ensure_ascii=False).encode() + b"\0")
        while data:
            self.wait()
            data = data[os.write(self.writer, data[:65536]):]
        oversized_event = False
        while True:
            end = self.buffer.find(0)
            if end == -1:
                self.wait(read=True)
                chunk = os.read(self.reader, 65536)
                if not chunk:
                    raise PdfRenderError(_UNAVAILABLE)
                if len(self.buffer) > 2 * 1024 * 1024:
                    # Network events can repeat a multi-megabyte data URI. All replies requested
                    # here are small (the PDF is streamed). Skip the rest of that event in chunks.
                    oversized_event = True
                    self.buffer.clear()
                self.buffer.extend(chunk)
                continue
            if oversized_event:
                del self.buffer[:end + 1]
                oversized_event = False
                continue
            response = json.loads(self.buffer[:end])
            del self.buffer[:end + 1]
            if response.get("id") == self.number:
                if "error" in response:
                    raise PdfRenderError(_UNAVAILABLE)
                return response["result"]


def print_document(html):
    browser = executable()
    with tempfile.TemporaryDirectory(prefix="egeshka-pdf-") as tmp:
        # Chrome expects pipe endpoints on fd 3/4. Only the literal redirection runs in sh;
        # all arguments are positional and no user content is passed to the shell.
        args = ["/bin/sh", "-c", 'exec 3<&0 4>&1; exec "$@" </dev/null >/dev/null', "--",
                browser, "--headless", "--remote-debugging-pipe", "--user-data-dir=" + tmp + "/profile",
                "--disable-background-networking", "--disable-component-update", "--disable-sync",
                "--disable-extensions", "--disable-gpu", "--disable-dev-shm-usage",
                "--no-first-run", "--no-default-browser-check", "--no-proxy-server",
                "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-breakpad", "--disable-crash-reporter",
                "--renderer-process-limit=2", "--js-flags=--max-old-space-size=192", "about:blank"]
        # Do not expose credentials or use another browser profile, cache or crash directory.
        env = {"HOME": tmp, "XDG_CACHE_HOME": tmp, "XDG_CONFIG_HOME": tmp, "TMPDIR": tmp,
               "PATH": os.defpath, "LANG": "C.UTF-8"}
        try:
            proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    env=env, start_new_session=True)
        except OSError as error:
            raise PdfRenderError(_UNAVAILABLE) from error
        try:
            cdp = _DevTools(proc, time.monotonic() + 45)
            target = cdp.call("Target.createTarget", {"url": "about:blank"})["targetId"]
            session = cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
            def call(method, params=None):
                return cdp.call(method, params, session)
            call("Network.enable")
            call("Network.setBlockedURLs", {"urls": ["http://*", "https://*", "ws://*", "wss://*", "file://*", "ftp://*"]})
            frame = call("Page.getFrameTree")["frameTree"]["frame"]["id"]
            call("Page.setDocumentContent", {"frameId": frame, "html": html})
            ready = call("Runtime.evaluate", {"expression": "window.pdfReady", "awaitPromise": True, "returnByValue": True})
            if ready.get("result", {}).get("value") is not True:
                raise PdfRenderError(_UNAVAILABLE)
            stream = call("Page.printToPDF", {"printBackground": True, "preferCSSPageSize": True,
                                               "displayHeaderFooter": False, "transferMode": "ReturnAsStream"})["stream"]
            result = bytearray()
            while True:
                part = call("IO.read", {"handle": stream, "size": 65536})
                decoded = base64.b64decode(part["data"], validate=True) if part.get("base64Encoded") else part["data"].encode()
                result.extend(decoded)
                if len(result) > _MAX_PDF:
                    raise PdfRenderError("Получился слишком большой PDF. Разделите подборку на части.", 413)
                if part["eof"]:
                    break
            if not result.startswith(b"%PDF-") or not result.rstrip().endswith(b"%%EOF"):
                raise PdfRenderError(_UNAVAILABLE)
            return bytes(result)
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise PdfRenderError(_UNAVAILABLE) from error
        finally:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()
            proc.stdin.close()
            proc.stdout.close()
