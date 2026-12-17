"""Audio, lyric alignment, stems, analysis, and live-sync service for LRC Cards.

Usage:
    python3 serve.py --music /path/to/music [--bind 127.0.0.1] [--port 8765]

Routes (all paths under `/api` are proxied from `/lrc-api` by Vite or a reverse proxy):
- GET  /api/events                     SSE stream: `job`, `clock`, `playhead`, `seek`, `presence`, `motion`
- GET  /api/jobs                       recent alignment, stems, and raag jobs (newest first)
- GET/POST /api/playhead               active device playhead anchor
- POST /api/playhead/seek              relay a seek request to the active device
- POST /api/motion                     relay audio-reactive motion frames to companion SSE streams
- GET  /api/motion/ws                  WebSocket variant for motion frames
- POST /api/songs/<id>/align           word sync on the song audio (`align/out-id/<id>/`)
- GET  /api/songs/<id>/job             word-sync job state and log tail
- GET  /api/songs/<id>/words           word-timing document (`.align.json`)
- GET  /api/songs/<id>/files           file locations and sizes for the song
- GET  /api/songs/<id>/peaks           100 Hz waveform peaks (`wave=vocals|music|mix|left|right`)
- GET  /api/songs/<id>/analysis        audio feature analysis (zone, key, Camelot, BPM, dynamics)
- PUT  /api/songs/<id>/publish         write `.lrc` beside the song's audio file (or spool with `--publish-spool`)
- POST /api/songs/<id>/stems           separate vocals and music via Demucs (`vocals.mp3`, `no_vocals.mp3`)
- GET  /api/songs/<id>/stems           stems job state and generated files
- POST /api/songs/<id>/raag            melodic / raag analysis (`--tonic` optional)
- GET  /api/songs/<id>/raag            raag job state and result
- GET  /lrc-stems/<id>/<file>.mp3      separated stem audio (supports HTTP byte ranges)
"""

import argparse
import base64
import glob
import hashlib
import http.server
import json
import os
import queue
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

HOME = os.path.dirname(os.path.abspath(__file__))
ALIGN_DIR = os.path.join(HOME, "align")
DEFAULT_VENV_PYTHON = os.path.join(ALIGN_DIR, ".venv", "bin", "python")

SONGS = re.compile(
    r"^/api/songs/([A-Za-z0-9_-]{1,64})/(align|job|words|peaks|analysis|publish|stems|raag|files)$"
)
STEM_FILE = re.compile(r"^/lrc-stems/([A-Za-z0-9_-]{1,64})/(vocals\.mp3|no_vocals\.mp3)$")
TONIC = re.compile(r"^([A-Ga-g][#b]?|auto)$")
AUDIO = (".m4a", ".mp3", ".flac", ".ogg", ".opus", ".wav", ".aac")
LIMIT_LRC = 256 * 1024
JOB_TIMEOUT = 45 * 60  # seconds one job command may run before it is killed

# Runtime configuration (set in main())
MUSIC = None
STORE = os.environ.get("LRC_STORE") or os.path.join(HOME, "store")
STEMS = os.environ.get("LRC_STEMS") or os.path.join(STORE, "stems")
OUT_ID = os.environ.get("LRC_ALIGN_OUT") or os.path.join(ALIGN_DIR, "out-id")
WORKSPACES = os.environ.get("LRC_WORKSPACES") or os.path.join(STORE, "workspaces")
PUBLISH_SPOOL = os.environ.get("LRC_PUBLISH_SPOOL") or ""
PYTHON = os.environ.get("LRC_PYTHON") or (
    DEFAULT_VENV_PYTHON if os.path.isfile(DEFAULT_VENV_PYTHON) else sys.executable
)
STATIC_DIR = None

jobs = {}
stem_jobs = {}
raag_jobs = {}
lock = threading.Lock()
library = None

streams = set()
stream_devices = {}  # stream queue -> device id (`?device=`), "" when none
streams_lock = threading.Lock()
playhead = None
playhead_lock = threading.Lock()


def store_dir(*parts):
    return os.path.join(STORE, *parts)


def subprocess_env():
    """Environment ensuring `lrc_align` is importable even without editable installation."""
    env = os.environ.copy()
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{ALIGN_DIR}{os.pathsep}{existing}" if existing else ALIGN_DIR
    return env


def job_event(job):
    """A job as the event stream sends it."""
    return json.dumps(
        {
            "kind": job.get("kind", "align"),
            "id": job.get("id", ""),
            "title": job.get("title", ""),
            "state": job["state"],
            "log": job["log"][-6:],
            "started": job.get("started"),
            "ended": job.get("ended"),
        }
    )


def send_event(name, data, skip_device=None):
    """Puts one named event on every open event stream (except `skip_device`)."""
    sent = 0
    with streams_lock:
        for q in streams:
            if skip_device and stream_devices.get(q) == skip_device:
                continue
            sent += 1
            try:
                q.put_nowait((name, data))
            except queue.Full:
                pass
    return sent


def tell(job):
    """Broadcasts a job update to every open event stream."""
    send_event("job", job_event(job))


def send_presence():
    """Broadcasts the currently connected device IDs to every open event stream."""
    with streams_lock:
        devices = list(stream_devices.values())
    send_event("presence", json.dumps({"devices": devices}, separators=(",", ":")))


def write_atomic(path, data):
    """Writes `data` (str or bytes) to `path` via a temp file in the same directory."""
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=parent, prefix=".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data.encode("utf-8") if isinstance(data, str) else data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def slug_of(name):
    """Lowercase dash-joined slug without leading track numbers."""
    s = re.sub(r"^\d+\s*[-.]\s*", "", name).lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def scan_library():
    """Walks `--music` once and indexes audio files by filename slug."""
    global library
    if not MUSIC:
        return {}
    if library is None:
        found = {}
        for folder, _, names in os.walk(MUSIC):
            for name in names:
                if name.lower().endswith(AUDIO):
                    found.setdefault(slug_of(os.path.splitext(name)[0]), []).append(
                        os.path.join(folder, name)
                    )
        library = found
    return library


def audio_by_id(song_id, hints):
    """Finds and caches the library file path for a Navidrome song ID."""
    ids_dir = store_dir("ids")
    memo = os.path.join(ids_dir, song_id + ".json")
    try:
        with open(memo, encoding="utf-8") as f:
            audio = json.load(f)["audio"]
        if os.path.isfile(audio):
            return audio
    except (OSError, ValueError, KeyError):
        pass

    path = hints.get("path", "")
    if MUSIC and path and path.lower().endswith(AUDIO):
        real = os.path.realpath(os.path.join(MUSIC, path))
        if real.startswith(os.path.realpath(MUSIC) + os.sep) and os.path.isfile(real):
            write_atomic(memo, json.dumps({"audio": real}))
            return real

    title, album = hints.get("title", ""), hints.get("album", "")
    if not title:
        return None
    found = list(scan_library().get(slug_of(title), []))
    for keep in (
        lambda p: slug_of(os.path.basename(os.path.dirname(p))) == slug_of(album),
        lambda p: os.path.basename(os.path.dirname(os.path.dirname(p))) == hints.get("year", ""),
        lambda p: re.match(
            r"0*%s\D" % re.escape(hints.get("track", "") or "x"), os.path.basename(p)
        ),
    ):
        narrowed = [p for p in found if keep(p)]
        found = narrowed or found
    if len(found) != 1:
        return None
    write_atomic(memo, json.dumps({"audio": found[0]}))
    return found[0]


def glob_escape(*parts):
    """Joins path parts and escapes glob wildcards."""
    return glob.escape(os.path.join(*parts))


def first(pattern):
    """Returns the first file matching a glob pattern, or None."""
    hits = sorted(glob.glob(pattern))
    return hits[0] if hits else None


def raag_of(song_id):
    """Reads the song's raag report JSON for the app, or None before analysis."""
    path = first(os.path.join(glob_escape(OUT_ID, song_id), "*", "*.raag.json"))
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError):
        return None
    tonic, found = doc.get("tonic") or {}, doc.get("raag_candidates") or []
    top = found[0] if found else {}
    return {
        "tonic": tonic.get("note") or "",
        "tonicConfidence": tonic.get("confidence") or 0,
        "tonicSource": tonic.get("source") or "auto",
        "classification": doc.get("classification", "unclassified"),
        "reason": doc.get("reason", ""),
        "name": top.get("name", ""),
        "confidence": top.get("confidence", 0),
        "swaras": (doc.get("features") or {}).get("swaras", []),
        "candidates": [{"name": c["name"], "confidence": c["confidence"]} for c in found[:3]],
    }


def kill_proc(p, timed_out):
    """Kills a subprocess and its process group on timeout."""
    timed_out.append(True)
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except OSError:
        p.kill()


def run_job(job, commands, cwd):
    """Runs queued commands sequentially under the heavy-work lock."""

    def log(text):
        job["log"] = (job["log"] + [text])[-40:]
        tell(job)

    with lock:
        job["state"] = "running"
        tell(job)
        try:
            env = subprocess_env()
            for cmd in commands:
                p = subprocess.Popen(
                    cmd,
                    cwd=cwd,
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    errors="replace",
                    start_new_session=True,
                )
                timed_out = []
                timer = threading.Timer(JOB_TIMEOUT, kill_proc, (p, timed_out))
                timer.daemon = True
                timer.start()
                try:
                    for line in p.stdout:
                        for part in line.replace("\r", "\n").splitlines():
                            if part.strip() and "Warning" not in part:
                                log(part.strip())
                    code = p.wait()
                finally:
                    timer.cancel()
                if timed_out:
                    log(
                        "%s timed out after %d min and was stopped"
                        % (os.path.basename(cmd[0]), JOB_TIMEOUT // 60)
                    )
                if code != 0 or timed_out:
                    job.update(state="failed", ended=time.time())
                    tell(job)
                    return
            job.update(state="done", ended=time.time())
        except Exception as e:  # noqa: BLE001 - any failure must transition job state out of running
            job["log"] = (job["log"] + ["error: %s" % e])[-40:]
            job.update(state="failed", ended=time.time())
        tell(job)


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        path = getattr(self, "path", "").split("?")[0]
        if path == "/api/motion" and len(args) >= 2 and str(args[1]).startswith("2"):
            return
        super().log_message(format, *args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def reply(self, code, obj=None):
        body = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code)
        if obj is not None:
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, path, content_type):
        """Serves a file with HTTP byte-range support for audio seeking."""
        size = os.path.getsize(path)
        range_header = self.headers.get("Range")
        start, end = 0, size - 1
        status = 200
        if range_header and size > 0:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if m:
                s_str, e_str = m.group(1), m.group(2)
                if s_str:
                    start = int(s_str)
                    end = min(int(e_str), size - 1) if e_str else size - 1
                elif e_str:
                    start = max(0, size - int(e_str))
                    end = size - 1
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.end_headers()
                    return
                status = 206

        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if length == 0:
            return
        try:
            with open(path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def files_of(self, song_id, hints):
        """Returns file paths, sizes, and mtimes for a song's artifacts."""

        def stat(path, expected=None):
            if path and os.path.isfile(path):
                st = os.stat(path)
                return {"path": path, "size": st.st_size, "mtime": st.st_mtime}
            return {"path": path or expected, "missing": True}

        ws = hints.get("ws", "")
        out_dir = glob_escape(OUT_ID, song_id)
        align = first(os.path.join(out_dir, "*", "*.align.json"))
        folder = os.path.dirname(align) if align else first(os.path.join(out_dir, "*"))
        audio = audio_by_id(song_id, hints)
        return {
            "workspace": (
                stat(os.path.join(WORKSPACES, ws + ".json"))
                if re.fullmatch(r"[0-9a-f-]{36}", ws)
                else None
            ),
            "wordSync": {
                "folder": folder or os.path.join(OUT_ID, song_id),
                "align": stat(
                    align, os.path.join(OUT_ID, song_id, "<song>", "<song>.align.json")
                ),
                "vocals": stat(
                    folder and os.path.join(folder, "vocals.wav"),
                    os.path.join(OUT_ID, song_id, "<song>", "vocals.wav"),
                ),
            },
            "stems": {
                "vocals": stat(os.path.join(STEMS, song_id, "vocals.mp3")),
                "music": stat(os.path.join(STEMS, song_id, "no_vocals.mp3")),
            },
            "audio": stat(audio),
            "published": stat(
                audio and os.path.splitext(audio)[0] + ".lrc",
                "<beside the song's audio file>.lrc",
            ),
        }

    def analysis_of(self, audio, cache):
        stat = os.stat(audio)
        key = {"audio": audio, "size": stat.st_size, "mtime": int(stat.st_mtime)}
        try:
            with open(cache, encoding="utf-8") as f:
                held = json.load(f)
            if held.get("of") == key:
                self.reply(200, held["analysis"])
                return
        except (OSError, ValueError):
            pass
        try:
            out = subprocess.run(
                [PYTHON, "-m", "lrc_align.analyze", audio],
                capture_output=True,
                cwd=ALIGN_DIR,
                env=subprocess_env(),
                text=True,
                timeout=180,
                check=True,
            ).stdout
            analysis = json.loads(out.strip().splitlines()[-1])
        except (subprocess.SubprocessError, ValueError, IndexError):
            self.reply(500, {"error": "the analysis failed"})
            return
        write_atomic(cache, json.dumps({"of": key, "analysis": analysis}))
        self.reply(200, analysis)

    def publish_to(self, audio, song_id):
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0 or size > LIMIT_LRC:
            self.reply(400, {"error": "lyrics: UTF-8 text, <= 256 KB"})
            return
        try:
            text = self.rfile.read(size).decode("utf-8")
        except ValueError:
            self.reply(400, {"error": "body is not UTF-8 text"})
            return

        if PUBLISH_SPOOL:
            os.makedirs(PUBLISH_SPOOL, exist_ok=True)
            name = "%d-%s" % (time.time_ns(), song_id)
            write_atomic(
                os.path.join(PUBLISH_SPOOL, name + ".json"),
                json.dumps({"audio": audio, "lrc": text}),
            )
            result = os.path.join(PUBLISH_SPOOL, name + ".result")
            for _ in range(60):
                try:
                    with open(result, encoding="utf-8") as f:
                        answer = json.load(f)
                    os.remove(result)
                    self.reply(200 if answer.get("ok") else 500, answer)
                    return
                except (OSError, ValueError):
                    time.sleep(0.25)
            self.reply(503, {"error": "the publish spool helper did not answer"})
            return

        target = os.path.splitext(audio)[0] + ".lrc"
        if MUSIC:
            real_target = os.path.realpath(target)
            real_music = os.path.realpath(MUSIC)
            if not real_target.startswith(real_music + os.sep):
                self.reply(403, {"error": "target path is outside the music library"})
                return
        try:
            write_atomic(target, text)
        except OSError as exc:
            self.reply(
                500,
                {
                    "error": (
                        f"could not write {target}: {exc.strerror or exc}. "
                        "Ensure --music is writable or configure --publish-spool."
                    )
                },
            )
            return
        self.reply(200, {"ok": True, "path": target})

    def songs(self, method):
        """Routes `/api/songs/<id>/<what>`; returns True if matched."""
        url = urllib.parse.urlsplit(self.path)
        m = SONGS.match(url.path)
        if not m:
            return False
        song_id, what = m.group(1), m.group(2)
        hints = {k: v[0][:500] for k, v in urllib.parse.parse_qs(url.query).items()}
        key = "id:" + song_id

        if what == "job" and method == "GET":
            self.reply(200, jobs.get(key, {"state": "none", "log": []}))
            return True
        if what == "stems" and method == "GET":
            files = [
                n
                for n in ("vocals.mp3", "no_vocals.mp3")
                if os.path.isfile(os.path.join(STEMS, song_id, n))
            ]
            job = stem_jobs.get(song_id, {"state": "none", "log": []})
            self.reply(
                200,
                {
                    "state": "done" if len(files) == 2 else job["state"],
                    "log": job["log"][-6:],
                    "files": files if len(files) == 2 else [],
                },
            )
            return True
        if what == "raag" and method == "GET":
            job = raag_jobs.get(song_id, {"state": "none", "log": []})
            busy = job["state"] in ("queued", "running")
            found = None if busy else raag_of(song_id)
            self.reply(
                200,
                {
                    "state": "done" if found else job["state"],
                    "log": job["log"][-6:],
                    "raag": found,
                },
            )
            return True
        if what == "words" and method == "GET":
            doc = first(os.path.join(glob_escape(OUT_ID, song_id), "*", "*.align.json"))
            if not doc:
                self.reply(404, {"error": "no word timing for this song yet"})
            else:
                with open(doc, encoding="utf-8") as f:
                    self.reply(200, json.load(f))
            return True
        if what == "files" and method == "GET":
            self.reply(200, self.files_of(song_id, hints))
            return True

        track = hints.get("wave", "")
        channel = {"left": "L", "right": "R"}.get(track)
        if what == "peaks" and method == "GET" and (channel or track == "mix"):
            wav = audio_by_id(song_id, hints)
            if not wav:
                self.reply(404, {"error": "no audio file found for this song in the library"})
                return True
            peaks_dir = store_dir("peaks")
            os.makedirs(peaks_dir, exist_ok=True)
            cache = os.path.join(peaks_dir, "%s-%s.v2.json" % (song_id, channel or "mix"))
        elif what == "peaks" and method == "GET" and track == "music":
            stem = os.path.join(STEMS, song_id, "no_vocals.mp3")
            if not os.path.isfile(stem):
                self.reply(404, {"error": "no separated music for this song yet: separate vocals"})
                return True
            wav, cache = stem, os.path.join(STEMS, song_id, "peaks-music.v2.json")
        elif what == "peaks" and method == "GET":
            wav = first(os.path.join(glob_escape(OUT_ID, song_id), "*", "vocals.wav"))
            if not wav:
                stem = os.path.join(STEMS, song_id, "vocals.mp3")
                wav = stem if os.path.isfile(stem) else None
            if not wav:
                self.reply(
                    404,
                    {"error": "no vocal stem for this song yet: separate vocals or run a word sync"},
                )
                return True
            cache = os.path.join(os.path.dirname(wav), "peaks.v2.json")

        if what == "peaks" and method == "GET":
            if not os.path.isfile(cache) or os.path.getmtime(cache) < os.path.getmtime(wav):
                try:
                    out = subprocess.run(
                        [PYTHON, "-m", "lrc_align.peaks", wav]
                        + (["--channel", channel] if channel else []),
                        check=True,
                        capture_output=True,
                        cwd=ALIGN_DIR,
                        env=subprocess_env(),
                        text=True,
                        timeout=120,
                    )
                    write_atomic(cache, out.stdout.strip().splitlines()[-1])
                except (subprocess.SubprocessError, IndexError):
                    self.reply(500, {"error": "the waveform could not be read"})
                    return True
            with open(cache, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return True

        audio = audio_by_id(song_id, hints)
        if not audio:
            self.reply(404, {"error": "no audio file found for this song in the library"})
            return True

        if what == "analysis" and method == "GET":
            self.analysis_of(audio, os.path.join(store_dir("analysis"), "id-" + song_id + ".json"))
        elif what == "publish" and method == "PUT":
            self.publish_to(audio, song_id)
        elif what == "align" and method == "POST":
            size = int(self.headers.get("Content-Length") or 0)
            if size <= 0 or size > LIMIT_LRC:
                self.reply(400, {"error": "lines: UTF-8 text, <= 256 KB"})
                return True
            try:
                text = self.rfile.read(size).decode("utf-8")
            except ValueError:
                self.reply(400, {"error": "body is not UTF-8 text"})
                return True
            if any(
                j["state"] in ("queued", "running")
                for j in list(jobs.values()) + list(stem_jobs.values())
            ):
                self.reply(409, {"error": "another job is running on the service"})
                return True
            lrc = os.path.join(store_dir("lines"), song_id + ".lrc")
            write_atomic(lrc, text)
            jobs[key] = {
                "state": "queued",
                "log": [],
                "started": time.time(),
                "title": hints.get("title", ""),
                "kind": "align",
                "id": song_id,
            }
            tell(jobs[key])
            cmd = [PYTHON, "-m", "lrc_align.cli", audio, lrc, "-o", os.path.join(OUT_ID, song_id)]
            stem = os.path.join(STEMS, song_id, "vocals.mp3")
            if os.path.isfile(stem):
                cmd += ["--stem", stem]
            threading.Thread(target=run_job, args=(jobs[key], [cmd], ALIGN_DIR), daemon=True).start()
            self.reply(202, jobs[key])
        elif what == "raag" and method == "POST":
            tonic = hints.get("tonic", "")
            if tonic and not TONIC.match(tonic):
                self.reply(400, {"error": "tonic: a note (C, C#, Db … B) or auto"})
                return True
            job = raag_jobs.get(song_id, {"state": "none", "log": []})
            if job["state"] in ("queued", "running"):
                self.reply(202, {"state": job["state"], "log": job["log"][-6:], "raag": None})
                return True
            found = raag_of(song_id)
            if found and not tonic:
                self.reply(200, {"state": "done", "log": [], "raag": found})
                return True
            raag_jobs[song_id] = {
                "state": "queued",
                "log": [],
                "started": time.time(),
                "title": hints.get("title", ""),
                "kind": "raag",
                "id": song_id,
            }
            tell(raag_jobs[song_id])
            cmd = [
                PYTHON,
                "-m",
                "lrc_align.raag.cli",
                audio,
                "-o",
                os.path.join(OUT_ID, song_id),
            ]
            if tonic:
                cmd += ["--tonic", tonic]
            threading.Thread(
                target=run_job, args=(raag_jobs[song_id], [cmd], ALIGN_DIR), daemon=True
            ).start()
            self.reply(202, {"state": "queued", "log": [], "raag": None})
        elif what == "stems" and method == "POST":
            if any(
                j["state"] in ("queued", "running")
                for j in list(jobs.values()) + list(stem_jobs.values())
            ):
                self.reply(409, {"error": "another job is running on the service"})
                return True
            target = os.path.join(STEMS, song_id)
            stem_jobs[song_id] = {
                "state": "queued",
                "log": [],
                "started": time.time(),
                "title": hints.get("title", ""),
                "kind": "stems",
                "id": song_id,
            }
            tell(stem_jobs[song_id])
            cmd = [PYTHON, "-m", "lrc_align.stems", audio, target]
            threading.Thread(
                target=run_job, args=(stem_jobs[song_id], [cmd], ALIGN_DIR), daemon=True
            ).start()
            self.reply(202, stem_jobs[song_id])
        else:
            self.send_error(405)
        return True

    def do_PUT(self):
        if self.songs("PUT"):
            return
        self.send_error(404)

    def api_playhead_post(self):
        """Records the active device's playhead anchor and broadcasts it on `/api/events`."""
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0 or size > 4096:
            self.reply(400, {"error": "playhead body must be 1..4096 bytes"})
            return
        try:
            body = json.loads(self.rfile.read(size))
        except ValueError:
            self.reply(400, {"error": "body is not JSON"})
            return
        if not isinstance(body, dict):
            self.reply(400, {"error": "playhead body must be an object"})
            return
        device = body.get("device")
        song_id = body.get("songId")
        position = body.get("position")
        playing = body.get("playing")
        speed = body.get("speed", 1)
        duration = body.get("duration", 0)
        if (
            not isinstance(device, str)
            or not device
            or (song_id is not None and not isinstance(song_id, str))
            or not isinstance(position, (int, float))
            or position < 0
            or not isinstance(playing, bool)
            or not isinstance(speed, (int, float))
            or speed <= 0
            or not isinstance(duration, (int, float))
            or duration < 0
        ):
            self.reply(400, {"error": "invalid playhead fields"})
            return
        state = {
            "device": device,
            "songId": song_id,
            "position": float(position),
            "playing": playing,
            "speed": float(speed),
            "duration": float(duration),
            "serverAt": int(time.time() * 1000),
        }
        with playhead_lock:
            global playhead
            playhead = state
        send_event("playhead", json.dumps(state))
        self.reply(200, state)

    def api_playhead_seek(self):
        """Relays a seek request from a follower device to the active playing device."""
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0 or size > 4096:
            self.reply(400, {"error": "seek body must be 1..4096 bytes"})
            return
        try:
            body = json.loads(self.rfile.read(size))
        except ValueError:
            self.reply(400, {"error": "body is not JSON"})
            return
        if not isinstance(body, dict):
            self.reply(400, {"error": "seek body must be an object"})
            return
        target = body.get("targetDevice")
        song_id = body.get("songId")
        position = body.get("position")
        if (
            not isinstance(target, str)
            or not target
            or (song_id is not None and not isinstance(song_id, str))
            or not isinstance(position, (int, float))
            or position < 0
        ):
            self.reply(400, {"error": "invalid seek fields"})
            return
        send_event(
            "seek",
            json.dumps({"targetDevice": target, "songId": song_id, "position": float(position)}),
        )
        self.reply(200, {"ok": True})

    def motion_socket(self):
        """WebSocket (RFC 6455) forwarding audio-reactive motion frames to companion SSE streams."""
        key = self.headers.get("Sec-WebSocket-Key")
        if (self.headers.get("Upgrade") or "").lower() != "websocket" or not key:
            self.reply(400, {"error": "a WebSocket upgrade is expected"})
            return
        accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        )
        self.wfile.write(
            b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + accept + b"\r\n\r\n"
        )
        self.wfile.flush()
        self.close_connection = True
        self.connection.settimeout(120)
        try:
            while True:
                head = self.rfile.read(2)
                if len(head) < 2:
                    break
                opcode, size = head[0] & 0x0F, head[1] & 0x7F
                if size == 126:
                    size = int.from_bytes(self.rfile.read(2), "big")
                elif size == 127:
                    size = int.from_bytes(self.rfile.read(8), "big")
                if not head[1] & 0x80 or size > 4096:
                    break
                mask = self.rfile.read(4)
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(self.rfile.read(size)))
                if opcode == 8:
                    self.wfile.write(b"\x88\x00")
                    self.wfile.flush()
                    break
                if opcode == 9 and size < 126:
                    self.wfile.write(bytes([0x8A, size]) + data)
                    self.wfile.flush()
                if opcode != 1:
                    continue
                try:
                    body = json.loads(data)
                except ValueError:
                    continue
                if isinstance(body, dict) and isinstance(body.get("d"), str) and isinstance(body.get("v"), list):
                    send_event("motion", json.dumps(body, separators=(",", ":")), skip_device=body["d"])
        except OSError:
            pass

    def api_motion_post(self):
        """Relays compact audio-reactive features/spectrum from the active device to SSE listeners."""
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0 or size > 4096:
            self.reply(400, {"error": "motion body must be 1..4096 bytes"})
            return
        try:
            body = json.loads(self.rfile.read(size))
        except ValueError:
            self.reply(400, {"error": "body is not JSON"})
            return
        if not isinstance(body, dict) or not isinstance(body.get("d"), str) or not isinstance(body.get("v"), list):
            self.reply(400, {"error": "invalid motion fields"})
            return
        listeners = send_event("motion", json.dumps(body, separators=(",", ":")), skip_device=body["d"])
        self.reply(200, {"listeners": listeners})

    def do_POST(self):
        if self.songs("POST"):
            return
        path = self.path.split("?")[0]
        if path == "/api/playhead":
            self.api_playhead_post()
            return
        if path == "/api/playhead/seek":
            self.api_playhead_seek()
            return
        if path == "/api/motion":
            self.api_motion_post()
            return
        self.send_error(404)

    def events(self):
        """SSE event stream for jobs, clock, playhead, seek, presence, and motion."""
        q = queue.Queue(maxsize=200)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        device = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get("device", [""])[0][:64]
        with streams_lock:
            streams.add(q)
            stream_devices[q] = device
        send_presence()
        try:
            self.wfile.write(b"retry: 3000\n\n")
            clock = json.dumps({"serverAt": int(time.time() * 1000)})
            self.wfile.write(f"event: clock\ndata: {clock}\n\n".encode())
            with playhead_lock:
                current_playhead = dict(playhead) if playhead is not None else None
            if current_playhead is not None:
                self.wfile.write(f"event: playhead\ndata: {json.dumps(current_playhead)}\n\n".encode())
            for job in list(jobs.values()) + list(stem_jobs.values()) + list(raag_jobs.values()):
                if job["state"] in ("queued", "running"):
                    self.wfile.write(f"event: job\ndata: {job_event(job)}\n\n".encode())
            self.wfile.flush()
            while True:
                try:
                    name, data = q.get(timeout=15)
                    self.wfile.write(f"event: {name}\ndata: {data}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with streams_lock:
                streams.discard(q)
                stream_devices.pop(q, None)
            send_presence()

    def serve_static(self, path):
        """Serves built static frontend files when `--static` is provided."""
        if not STATIC_DIR:
            self.send_error(404)
            return
        rel = urllib.parse.unquote(path)
        if rel.startswith("/lrc/"):
            rel = rel[5:]
        elif rel == "/lrc":
            rel = ""
        rel = rel.lstrip("/")
        base = os.path.realpath(STATIC_DIR)
        candidate = os.path.realpath(os.path.join(base, rel or "index.html"))
        if not candidate.startswith(base + os.sep) and candidate != base:
            self.send_error(403)
            return
        if not os.path.isfile(candidate):
            candidate = os.path.join(base, "index.html")
        if not os.path.isfile(candidate):
            self.send_error(404)
            return
        ext = os.path.splitext(candidate)[1].lower()
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".json": "application/json",
            ".png": "image/png",
        }.get(ext, "application/octet-stream")
        self.serve_file(candidate, ctype)

    def do_GET(self):
        if self.songs("GET"):
            return
        path = urllib.parse.urlsplit(self.path).path
        stem_match = STEM_FILE.match(path)
        if stem_match:
            stem_path = os.path.join(STEMS, stem_match.group(1), stem_match.group(2))
            if not os.path.isfile(stem_path):
                self.reply(404, {"error": "stem not found"})
                return
            self.serve_file(stem_path, "audio/mpeg")
            return
        if path == "/api/events":
            self.events()
            return
        if path == "/api/motion/ws":
            self.motion_socket()
            return
        if path == "/api/playhead":
            with playhead_lock:
                current_playhead = dict(playhead) if playhead is not None else None
            self.reply(200, {"playhead": current_playhead, "serverAt": int(time.time() * 1000)})
            return
        if path == "/api/jobs":
            rows = (
                [("word sync", k, j) for k, j in jobs.items()]
                + [("stems", k, j) for k, j in stem_jobs.items()]
                + [("raag", k, j) for k, j in raag_jobs.items()]
            )
            self.reply(
                200,
                [
                    {
                        "id": k,
                        "slug": j.get("title") or k,
                        "kind": kind,
                        "state": j["state"],
                        "started": j.get("started"),
                        "ended": j.get("ended"),
                        "log": j.get("log", [])[-40:],
                    }
                    for kind, k, j in sorted(rows, key=lambda row: -row[2].get("started", 0))
                ],
            )
            return
        self.serve_static(path)


def main():
    p = argparse.ArgumentParser(description="Audio and lyric alignment service for LRC Cards")
    p.add_argument("--bind", default=os.environ.get("LRC_BIND", "127.0.0.1"))
    p.add_argument("--port", type=int, default=int(os.environ.get("LRC_PORT", "8765")))
    p.add_argument(
        "--music",
        default=os.environ.get("LRC_MUSIC"),
        help="path to the music library directory (must match Navidrome's library)",
    )
    p.add_argument("--store", default=STORE, help="directory for service caches and metadata")
    p.add_argument("--stems", default="", help="directory for separated stem MP3s (default: <store>/stems)")
    p.add_argument("--align-out", default=OUT_ID, help="directory for alignment outputs")
    p.add_argument("--workspaces", default="", help="workspace directory (default: <store>/workspaces)")
    p.add_argument("--publish-spool", default=PUBLISH_SPOOL, help="optional spool directory for read-only libraries")
    p.add_argument("--python", default=PYTHON, help="Python executable used to invoke lrc_align modules")
    p.add_argument("--static", default=os.environ.get("LRC_STATIC"), help="optional built frontend directory (e.g. app/dist)")
    a = p.parse_args()

    global MUSIC, STORE, STEMS, OUT_ID, WORKSPACES, PUBLISH_SPOOL, PYTHON, STATIC_DIR
    MUSIC = a.music if a.music and os.path.isdir(a.music) else None
    STORE = os.path.abspath(a.store)
    STEMS = os.path.abspath(a.stems) if a.stems else os.path.join(STORE, "stems")
    OUT_ID = os.path.abspath(a.align_out)
    WORKSPACES = os.path.abspath(a.workspaces) if a.workspaces else os.path.join(STORE, "workspaces")
    PUBLISH_SPOOL = os.path.abspath(a.publish_spool) if a.publish_spool else ""
    PYTHON = a.python
    STATIC_DIR = os.path.abspath(a.static) if a.static and os.path.isdir(a.static) else None

    print(
        f"serving on http://{a.bind}:{a.port}/ "
        f"(music={MUSIC or 'unset'}, store={STORE}, stems={STEMS}, python={PYTHON})"
    )
    class Server(http.server.ThreadingHTTPServer):
        daemon_threads = True

    Server((a.bind, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
