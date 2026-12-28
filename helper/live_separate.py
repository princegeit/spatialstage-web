"""
Live separation for the SpatialStage web app: splits the sound the page sends into vocals, drums and bass
while it plays. The same thing the Pd rig does in pd/livesep/livesep~.c, with the same model - keep the two
alike when either changes.

The page opens a WebSocket (spatialstage_helper.py, GET /v1/live/stream?rate=&buffer=&lite=) and sends its
sound as blocks of 10 ms: 32-bit floats, the whole left channel and then the whole right one. For each block k
(counting from 0) it gets one message back: k and a flag as 32-bit integers, then vocals L R, drums L R and -
if the flag is 1 - bass L R. A block that could not be made in time is left out. "Other" is not sent: the page
keeps the sound it sent and takes the stems out of it, so whatever happens here the sound itself stays whole.
In light mode there is no bass network (the heaviest); the page takes bass from the lowest notes of the rest.
Text messages are JSON. From the page: {"lite": true}. To it: {"ready": true, "full": is this PC fast enough for all three networks}, {"error": why}, {"taken": true} when
another page has started a separation of its own (one at a time), and once a second {"busy": [ms per hop of the
three networks], "jumps": n, "lite": true}.

What the networks return is not sent as it is: each stem is rebuilt from the sound itself with soft masks (per
frequency, its size over the sizes of all of them, the rest counted too), as livesep~ does - their 8-bit hash,
and its opposite in "other", would otherwise buzz on every speaker once the stems are spread around a room. The
masks' windows make the answers LOOK hops (20 ms) later; the networks keep the whole buffer.

The model is StemgenRT by sweetspotsoundsystem: three networks working on hops of 128 samples at 44.1 kHz,
each in its own thread here so that each can have its own processor core. Its weights are CC BY-NC-SA 4.0,
for NON-COMMERCIAL use, so they are not part of the helper: each PC downloads them from their author the first
time, and cuts them into the three networks, converted to 8 bits so that an ordinary processor keeps up.
"""
import ctypes
import hashlib
import importlib
import importlib.util
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.request import Request, urlopen

# 1.26: the rig's version, and 10% faster at this than 1.32. sympy: its quantizer needs it and does not say so to pip.
PACKAGES = ["onnx==1.23.2", "onnxruntime==1.26.0", "sympy"]
MODEL_URL = "https://github.com/sweetspotsoundsystem/StemgenRT-5.8/releases/download/v0.7.0/independent.onnx"
MODEL_SHA256 = "0a49388dd2a47986ab9a161c8764c22853b4d601c188ac052eb530f076d513c7"
# network -> the tensor in the full model that is its stem
NETS = {"vocals": "/vocals/Div_2_output_0", "drums": "/drums/Add_6_output_0", "bass": "/bass/Div_3_output_0"}

HOP = 128
RATE = 44100
RING = 256               # hops kept
TRY = 100                # hops a network is timed with before it starts (0.3 s)
SILENT = 3e-5            # less than one step of 16-bit sound: a hop below it is digital silence, and after
REST = 35                # this many (0.1 s) the networks rest until there is sound again - see livesep~.c
SAME = 0.03              # a stem this close to the input (-15 dB) counts as the whole of it
HALF = 24                # half the length of the resampling filters, in samples
MASK_N = 1024            # the soft masks: windows of this many samples (sqrt-Hann), one every second hop
MASK_HOPS = MASK_N // HOP
LOOK = MASK_HOPS - 1     # hops a hop waits for the last window over it
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

setup = {"installing": False, "message": "", "error": ""}
setup_lock = threading.Lock()


# --------------------------------------------------------------- set-up --

def model_dir(home):
    return Path(home) / "models" / "live"


def installed(home):
    return all((model_dir(home) / f"{n}.onnx").is_file() for n in NETS) and importlib.util.find_spec("onnxruntime") is not None


def view(home):
    """What the page is told."""
    return {"installed": installed(home), "installing": setup["installing"], "message": setup["message"],
            "error": setup["error"], "running": current["live"] is not None}


def start_install(home, log=print):
    with setup_lock:
        if not setup["installing"]:
            setup.update(installing=True, error="", message="checking")
            threading.Thread(target=_install, args=(Path(home), log), daemon=True).start()
    return view(home)


def _is_model(path):
    return path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == MODEL_SHA256


def _download(full):
    setup["message"] = "downloading the model (32 MB)"
    got = full.stat().st_size if full.is_file() else 0
    try:
        r = urlopen(Request(MODEL_URL, headers={"Range": f"bytes={got}-"} if got else {}), timeout=60)
    except OSError as e:
        if getattr(e, "code", 0) != 416:                  # 416: there is no more of it than we have
            raise
        full.unlink()
        return _download(full)
    with r, open(full, "ab" if r.status == 206 else "wb") as f:
        got = got if r.status == 206 else 0
        size = got + int(r.headers.get("Content-Length") or 0)
        while chunk := r.read(1 << 16):
            f.write(chunk)
            got += len(chunk)
            if size >= got:
                setup["message"] = f"downloading the model (32 MB), {100 * got // size}%"
    if got < size:
        raise RuntimeError("the download broke off - try again, it goes on from there")


def _install(home, log):
    try:
        if installed(home):
            return
        have = subprocess.run([sys.executable, "-c", "import onnx, onnxruntime, sympy"], capture_output=True, timeout=120,
                              creationflags=NO_WINDOW).returncode == 0
        if not have:
            setup["message"] = "installing (one time, about a minute)"
            log("Installing the live separator...")
            r = subprocess.run([sys.executable, "-m", "pip", "install", "--no-warn-script-location",
                                "--disable-pip-version-check", *PACKAGES], capture_output=True, text=True,
                               timeout=1200, creationflags=NO_WINDOW)
            if r.returncode != 0:
                tail = (r.stdout + r.stderr).strip().splitlines()
                raise RuntimeError("could not install it: " + (tail[-1] if tail else f"pip exit code {r.returncode}"))
        d = model_dir(home)
        d.mkdir(parents=True, exist_ok=True)
        full = d / "download.part"                         # kept until it has been used: a second try goes on from it
        if not _is_model(full):
            _download(full)
            if not _is_model(full):
                full.unlink()
                raise RuntimeError("the downloaded model is not the expected file - try again")
        setup["message"] = "preparing the model (under a minute)"
        r = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--make", str(full), str(d)],
                           capture_output=True, text=True, timeout=600, creationflags=NO_WINDOW)
        if r.returncode != 0:
            tail = (r.stdout + r.stderr).strip().splitlines()
            raise RuntimeError("could not prepare the model: " + (tail[-1] if tail else f"exit code {r.returncode}"))
        full.unlink()
        importlib.invalidate_caches()                     # what pip just added
        if not installed(home):
            raise RuntimeError("it was installed but cannot be found - start the helper again")
        log("The live separator is ready.")
    except Exception as e:
        setup["error"] = str(e)[:300]
        log(f"Live separator: {e}")
    finally:
        setup["message"] = ""
        setup["installing"] = False


def make_models(full, out_dir):
    import onnx
    from onnx.utils import extract_model
    from onnxruntime.quantization import QuantType, quantize_dynamic
    import quick_separate
    shutil.copyfile(full, Path(out_dir) / "full.onnx")      # extract_model goes by the file's extension
    full = str(Path(out_dir) / "full.onnx")
    inputs = [i.name for i in onnx.load(full).graph.input]
    for net, out in NETS.items():
        states = [n for n in inputs if n.startswith(net + "_")]
        tmp = Path(out_dir) / f"{net}-float.onnx"
        extract_model(full, str(tmp), ["audio_chunk"] + states, [out] + ["next_" + s for s in states], check_model=False)
        quantize_dynamic(str(tmp), str(Path(out_dir) / f"{net}.part.onnx"), weight_type=QuantType.QInt8)
        quick_separate.lay_out(tmp, net, Path(out_dir) / f"{net}-long.onnx")      # for songs that are known already, much quicker
        tmp.unlink()
    for net in NETS:
        (Path(out_dir) / f"{net}.part.onnx").replace(Path(out_dir) / f"{net}.onnx")
    Path(full).unlink()


# ------------------------------------------------------------ the sound --

def resample_matrix(n_in, n_out, shift):
    """Block resampler: n_out samples from the last n_in + 2 * HALF, as one matrix. Row j is the output sample
    at input position (j - shift) * n_in / n_out from the start of the newest block, so with shift = 0 it needs
    HALF samples past the block, and with shift >= HALF * n_out / n_in none."""
    np = load_numpy()
    pos = (np.arange(n_out) - shift) * n_in / n_out
    first = -int(math.ceil(shift * n_in / n_out)) - HALF
    cols = np.arange(first, first + n_in + 2 * HALF + 1)
    cut = 0.96 * min(1.0, n_out / n_in)
    x = pos[:, None] - cols[None, :]
    win = np.i0(9.0 * np.sqrt(np.clip(1 - (x / HALF) ** 2, 0, 1))) / np.i0(9.0) * (np.abs(x) < HALF)
    m = cut * np.sinc(cut * x) * win
    return (m / m.sum(1, keepdims=True)).astype(np.float32), first


def load_numpy():
    """numpy without its own threads: for the little matrices here they cost two or three processor cores, waiting."""
    key = "OPENBLAS_NUM_THREADS"
    had = os.environ.get(key)
    os.environ[key] = "1"                                 # read once, when it is loaded
    try:
        import numpy
    finally:
        os.environ.pop(key) if had is None else os.environ.update({key: had})
    return numpy


def hurry(level):
    """This thread goes before others: 1 above normal (the networks), 2 highest (what passes the sound on; it does
    little, but when it has to wait on a busy PC everything comes late)."""
    if os.name == "nt":
        ctypes.windll.kernel32.SetThreadPriority(ctypes.c_void_p(-2), level)


class Net(threading.Thread):
    """One of the three networks, in its own thread (net_thread in livesep~.c)."""

    def __init__(self, live, name, path):
        super().__init__(daemon=True)
        np = load_numpy()
        import onnxruntime as ort
        o = ort.SessionOptions()
        o.intra_op_num_threads = 1
        o.inter_op_num_threads = 1
        o.add_session_config_entry("session.set_denormal_as_zero", "1")
        self.live, self.net = live, name
        self.sess = ort.InferenceSession(str(path), o, providers=["CPUExecutionProvider"])
        ins = self.sess.get_inputs()
        self.history = next(i.name for i in ins if "audio_history" in i.name)
        # Two sets of memory, bound once: each run reads one and writes the other, and nothing is copied.
        # (An OrtValue on the processor shares the array it was made from.)
        value = ort.OrtValue.ortvalue_from_numpy
        self.audio, self.result = np.zeros(ins[0].shape, np.float32), np.zeros((1, 1, 2, HOP), np.float32)
        self.state = [{i.name: np.zeros(i.shape, np.float32) for i in ins[1:]} for _ in range(2)]
        bound = [{n: value(a) for n, a in s.items()} for s in self.state]
        audio, result, first = value(self.audio), value(self.result), self.sess.get_outputs()[0].name
        self.bindings = []
        for read, write in ((bound[0], bound[1]), (bound[1], bound[0])):
            b = self.sess.io_binding()
            b.bind_ortvalue_input(ins[0].name, audio)
            b.bind_ortvalue_output(first, result)
            for n in read:
                b.bind_ortvalue_input(n, read[n])
                b.bind_ortvalue_output("next_" + n, write[n])
            self.bindings.append(b)
        self.out = np.zeros((RING, 2, HOP), np.float32)
        self.tag = [-1] * RING
        self.done = -1
        self.jumps = 0
        self.busy = 0.0
        self.calls = 0
        self.wake = threading.Event()
        self.speed = 0.0                                  # ms a hop takes, tried out before it starts
        self.tried = threading.Event()

    def run(self):
        np = load_numpy()
        hurry(1)
        # All three at once and beside whatever else the PC is doing: that is how they will have to work.
        self.audio[...] = np.random.default_rng(1).normal(0, 0.1, self.audio.shape)
        for k in range(TRY + 10):
            if k == 10:
                t0 = time.perf_counter()
            self.sess.run_with_iobinding(self.bindings[k % 2])
        self.speed = 1000 * (time.perf_counter() - t0) / TRY
        self.tried.set()
        live = self.live
        nothing = np.zeros((2, HOP), np.float32)
        which, nxt, skip, fresh = 0, 0, 2, True
        while not live.quit:
            avail = live.written
            if (self.net == "bass" and live.lite) or avail < 1 or (not fresh and nxt >= avail):
                fresh = fresh or (self.net == "bass" and live.lite)
                self.wake.wait(0.2)
                self.wake.clear()
                continue
            if fresh or avail - nxt > live.delay:         # just started, or what it would make is already past
                if not fresh:
                    self.jumps += 1
                nxt = avail - 1
                for n, a in self.state[which].items():
                    if fresh or "tail" in n:
                        a[...] = 0
                past = self.state[which][self.history]
                back = range(nxt - past.size // 2 // HOP, nxt)
                past[...] = np.concatenate([live.hops[k % RING] if k >= 0 else nothing for k in back], axis=1).reshape(past.shape)
                skip, fresh = 2, False
            elif live.still[nxt % RING] > REST:           # digital silence: rest, with the memory as it is
                self.put(nxt - 1, nothing)
                skip = 0
                nxt += 1
                continue
            self.audio[...] = live.hops[nxt % RING].reshape(self.audio.shape)
            t0 = time.perf_counter()
            self.sess.run_with_iobinding(self.bindings[which])
            self.busy += time.perf_counter() - t0
            self.calls += 1
            which = 1 - which
            if skip:
                skip -= 1
            else:
                self.put(nxt - 1, self.result[0, 0])      # running hop k completes hop k-1
            nxt += 1

    def put(self, hop, sound):
        self.tag[hop % RING] = -1
        self.out[hop % RING] = sound
        self.tag[hop % RING] = hop
        self.done = hop
        live = self.live
        if all(n.tag[hop % RING] == hop for n in (live.nets[:2] if live.lite else live.nets)):     # the last of them
            live.news.set()


class Live:
    """One page's live separation: feed() its blocks; send(bytes or str) is called with the answers."""

    def __init__(self, home, rate, buffer_ms, lite, send):
        np = load_numpy()
        if rate % 100 or not 22050 <= rate <= 192000:
            raise ValueError(f"cannot work at {rate} Hz")
        self.np = np
        self.n = rate // 100                              # samples in a block of 10 ms
        self.lite = bool(lite)
        self.delay = max(4, min(86, math.ceil(buffer_ms / 1000 * RATE / HOP)))
        self.send = send
        self.quit = False
        self.news = threading.Event()                     # a hop all networks have finished
        self.hops = np.zeros((RING, 2, HOP), np.float32)  # the sound at 44.1 kHz
        self.still = [RING] * RING                        # hops of digital silence in a row, up to this one
        self.written = 0                                  # complete hops in it
        self.part = np.zeros((2, 0), np.float32)
        self.same_rate = rate == RATE
        if not self.same_rate:
            self.shift = int(math.ceil(HALF * 441 / self.n)) + 1
            self.down, self.down_first = resample_matrix(self.n, 441, self.shift)
            self.up, self.up_first = resample_matrix(441, self.n, 0)
            self.past = np.zeros((2, -self.down_first), np.float32)
            self.part = np.zeros((2, 0), np.float32)
            self.drop = self.shift                        # the first samples are from before the sound began
        self.nets = [Net(self, n, model_dir(home) / f"{n}.onnx") for n in NETS]
        self.err, self.level, self.keep = np.zeros(3), 0.0, np.ones(3)
        self.raw = np.zeros((RING, 6, HOP), np.float32)  # the networks' stems, arbitrated
        self.ok = [False] * RING
        self.win = np.sqrt(0.5 - 0.5 * np.cos(2 * np.pi * np.arange(MASK_N) / MASK_N)).astype(np.float32)
        self.win_out = 0.5 * self.win                     # the windows' squares add up to 2
        self.buf = np.zeros((4, 2, MASK_N), np.float32)   # the last MASK_HOPS hops: the sound, then the stems
        self.acc = np.zeros((3, 2, MASK_N), np.float32)   # the masked stems of those hops, being added up
        self.mixed = np.zeros((RING, 6, HOP), np.float32)   # the stems as sent
        self.mixed_tag = [-1] * RING
        self.next_mix = 0
        self.threads = [*self.nets, threading.Thread(target=self._answer, daemon=True)]
        sys.setswitchinterval(0.001)                      # five threads share Python: none waits long for its turn
        for t in self.threads:
            t.start()
        for n in self.nets:
            n.tried.wait(5)

    @property
    def full(self):
        """Is this PC fast enough for all three networks? One that has no fifth of its time to spare falls behind
        as soon as anything else happens."""
        return max(n.speed for n in self.nets) < 0.8 * 1000 * HOP / RATE

    def feed(self, block):
        """block: float32 array (2, n)."""
        np = self.np
        block = np.where(np.abs(block) < 100, block, 0).astype(np.float32)      # also NaN, which a network would never forget
        if not self.same_rate:
            x = np.concatenate([self.past, block], axis=1)
            y = x[:, :self.down.shape[1]] @ self.down.T if x.shape[1] >= self.down.shape[1] else \
                np.pad(x, ((0, 0), (0, self.down.shape[1] - x.shape[1]))) @ self.down.T
            self.past = x[:, -self.past.shape[1]:]
            block = y[:, self.drop:]
            self.drop = 0
        self.part = np.concatenate([self.part, block], axis=1)
        count = self.part.shape[1] // HOP
        for k in range(self.written, self.written + count):
            hop = self.part[:, (k - self.written) * HOP:(k - self.written + 1) * HOP]
            self.hops[k % RING] = hop
            self.still[k % RING] = self.still[(k - 1) % RING] + 1 if np.abs(hop).max() < SILENT else 0
        if count:
            self.part = self.part[:, count * HOP:]
            self.written += count
            for n in self.nets:
                n.wake.set()

    def close(self):
        self.quit = True
        for n in self.nets:
            n.wake.set()
        self.news.set()
        for t in self.threads:
            if t is not threading.current_thread():
                t.join(5)

    # Which networks to believe for this hop (arbitrate in livesep~.c): when two of them both return the whole
    # sound, only the closer one is kept.
    def _mix(self, hop):
        np, nets = self.np, self.nets[:2] if self.lite else self.nets
        missing = [n for n in nets if n.tag[hop % RING] != hop]
        if missing:         # None: not yet. False: never, a network has gone past it or its time is up.
            return False if any(n.done > hop for n in missing) or self.written - hop > self.delay + 4 else None
        m = self.hops[hop % RING]
        s = np.stack([n.out[hop % RING] for n in nets])
        if any(n.tag[hop % RING] != hop for n in nets):
            return False                                  # overwritten while it was being read
        a = math.exp(-HOP / RATE / 0.06)
        self.level = a * self.level + (1 - a) * float((m * m).sum())
        e = ((m[None] - s) ** 2).sum((1, 2))
        self.err[:len(nets)] = a * self.err[:len(nets)] + (1 - a) * e
        close = self.err[:len(nets)] < SAME * self.level
        want = np.ones(len(nets))
        if close.sum() > 1:
            want[close] = 0
            want[int(np.argmin(self.err[:len(nets)]))] = 1
        old = self.keep[:len(nets)].copy()
        new = old + np.clip(want - old, -0.1, 0.1)
        self.keep[:len(nets)] = new
        g = old[:, None] + (new - old)[:, None] * (np.arange(1, HOP + 1) / HOP)[None]
        out = self.raw[hop % RING]
        out[:] = 0
        out[:2 * len(nets)] = (s * g[:, None].astype(np.float32)).reshape(2 * len(nets), HOP)
        return True

    # The soft masks (mask_window and advance in livesep~.c): hop h's stems (none if it could not be made), a
    # window every second hop, and then hop h - LOOK is finished. Per channel and frequency each stem gets the
    # sound itself times its size over the sizes of all of them, the rest (sound minus stems) counted too: so a
    # stem holds only what the sound has, and never the opposite of another stem.
    def _stage(self, h, ok):
        np, nets, b, a = self.np, 2 if self.lite else 3, self.buf, self.acc
        b[..., :-HOP] = b[..., HOP:]                      # both now hold hops h - LOOK .. h
        a[..., :-HOP] = a[..., HOP:]
        a[..., -HOP:] = 0
        b[0, :, -HOP:] = self.hops[h % RING]
        b[1:, :, -HOP:] = 0
        if ok:
            b[1:1 + nets, :, -HOP:] = self.raw[h % RING][:2 * nets].reshape(nets, 2, HOP)
        self.ok[h % RING] = ok
        if h % 2:
            F = np.fft.rfft(b[:1 + nets] * self.win, axis=-1)
            M, S = F[0], F[1:]
            size = np.abs(S)
            share = size / (size.sum(0) + np.abs(M - S.sum(0)) + 1e-12)
            a[:nets] += np.fft.irfft(share * M, MASK_N, axis=-1) * self.win_out
        p = h - LOOK
        if p >= 0:
            out = self.mixed[p % RING]
            out[:] = 0
            out[:2 * nets] = a[:nets, :, :HOP].reshape(2 * nets, HOP)
            self.mixed_tag[p % RING] = p if self.ok[p % RING] else -1

    def _answer(self):
        np, k, told, last = self.np, 0, time.monotonic(), [(0.0, 0)] * 3
        half = 0 if self.same_rate else HALF
        hurry(2)
        while not self.quit:
            first = max(0, (441 * k - half) // HOP)
            final = (441 * (k + 1) + half) // HOP if half else (441 * (k + 1) - 1) // HOP
            while self.next_mix <= final + LOOK:
                r = self._mix(self.next_mix)
                if r is None:
                    break
                self._stage(self.next_mix, r)
                self.next_mix += 1
            if self.next_mix <= final + LOOK:
                self.news.wait(0.02)
                self.news.clear()
            else:
                if all(self.mixed_tag[h % RING] == h for h in range(first, final + 1)):
                    self.send(struct.pack("<II", k, 0 if self.lite else 1) + self._block(k, first, final).tobytes())
                k += 1
            now = time.monotonic()
            if now - told >= 1:
                told, busy = now, []
                for i, n in enumerate(self.nets):
                    b, c = n.busy - last[i][0], n.calls - last[i][1]
                    busy.append(round(1000 * b / c, 2) if c else 0)
                    last[i] = (n.busy, n.calls)
                self.send(json.dumps({"busy": busy, "jumps": sum(n.jumps for n in self.nets), "lite": self.lite}))

    def _block(self, k, first, final):
        np = self.np
        s = np.concatenate([self.mixed[h % RING] for h in range(first, final + 1)], axis=1)
        start = 441 * k - first * HOP                     # where the block begins in s
        if self.same_rate:
            out = s[:, start:start + 441]
        else:
            lead = start + self.up_first
            if lead < 0:
                s = np.pad(s, ((0, 0), (-lead, 0)))
                lead = 0
            s = s[:, lead:lead + self.up.shape[1]]
            if s.shape[1] < self.up.shape[1]:
                s = np.pad(s, ((0, 0), (0, self.up.shape[1] - s.shape[1])))
            out = s @ self.up.T
        return np.ascontiguousarray(out[:4] if self.lite else out, np.float32)


# -------------------------------------------------------- the WebSocket --

current = {"live": None}
current_lock = threading.Lock()


def serve(handler, home, rate, buffer_ms, lite, log=print):
    """Takes over an HTTP request of the helper (BaseHTTPRequestHandler) that asks for a WebSocket."""
    import base64
    import socket
    np = load_numpy()
    key = handler.headers.get("Sec-WebSocket-Key") or ""
    accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
    handler.close_connection = True
    conn = handler.connection
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    conn.sendall(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                  f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode())
    out_lock = threading.Lock()

    def frame(opcode, data):
        n = len(data)
        head = bytes([0x80 | opcode, n]) if n < 126 else bytes([0x80 | opcode, 126]) + struct.pack(">H", n) if n < 65536 \
            else bytes([0x80 | opcode, 127]) + struct.pack(">Q", n)
        with out_lock:
            conn.sendall(head + data)

    def send(data):
        try:
            frame(1, data.encode()) if isinstance(data, str) else frame(2, data)
        except OSError:
            pass                                          # the page has gone; the reader below finds out too

    live = None
    try:
        with current_lock:                                # one at a time: a newer page takes over
            if current["live"]:
                current["live"].close()
            try:
                live = current["live"] = Live(home, rate, buffer_ms, lite, send)
            except Exception as e:
                send(json.dumps({"error": str(e)[:300]}))
                return
        log(f"Live separation on ({rate} Hz{', light' if lite else ''}).")
        send(json.dumps({"ready": True, "full": live.full}))
        read = handler.rfile.read
        hurry(2)                                          # a thread of this connection alone, so it need not be undone
        while not live.quit:
            head = read(2)
            if len(head) < 2:
                break
            op, n = head[0] & 15, head[1] & 127
            if n == 126:
                n = struct.unpack(">H", read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", read(8))[0]
            if n > 1 << 20 or not head[1] & 128:
                break
            mask = np.frombuffer(read(4), np.uint8)
            data = np.frombuffer(read(n), np.uint8)
            if len(data) < n:
                break
            data = (data ^ np.resize(mask, n)).tobytes()
            if op == 8:
                break
            if op == 9:
                frame(10, data)
            elif op == 2 and n == live.n * 8:
                live.feed(np.frombuffer(data, "<f4").reshape(2, live.n))
            elif op == 1:
                msg = json.loads(data)
                if "lite" in msg:
                    live.lite = bool(msg["lite"])
                    live.nets[2].wake.set()
        if live.quit:
            send(json.dumps({"taken": True}))
    except (OSError, ValueError, struct.error):
        pass
    finally:
        if live:
            live.close()
            with current_lock:
                if current["live"] is live:
                    current["live"] = None
            log("Live separation off.")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--make":
        make_models(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
