"""
Stems out of a few seconds of a song, as soon as they are asked for: what a deck of the Decks plays of a song that was
never split is separated while it plays, a little ahead of what is heard (webapp/js/decklive.js decides which seconds).
The networks and the soft masks are those of Live separate (live_separate.py: StemgenRT by sweetspotsoundsystem,
CC BY-NC-SA 4.0, NON-COMMERCIAL use only). Nothing is written to the disk.

    Pieces(models_folder, threads).stems(x, lead, wanted)  ->  {stem: (2, n)}     x: (2, lead + n) at 44.1 kHz; the first
        `lead` samples only warm the networks up, which have a memory. Several at once run on a processor core each.

    python quick_separate.py models_folder [threads]
        reads a line of JSON {"id", "bytes", "lead", "stems"} and that many bytes (16-bit stereo) at a time, and answers
        each, in any order, with a line {"id", "bytes"} and the wanted stems one after another, or {"id", "error"}.

As in the Light mode of Live separate, the bass is what is low in what voice and drums leave over, unless it is wanted alone:
its own network is the slowest, and all three together do not keep up with the music on an ordinary PC.
"""
import json
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np  # noqa: E402

HOP, RATE, MASK_N, STEP = 128, 44100, 1024, 256
STEMS = ("vocals", "drums", "bass", "other")


def needed(stems):
    """The networks to run for these stems."""
    if tuple(stems) == ("bass",):
        return ["bass"]
    if "other" in stems:
        return ["vocals", "drums"]
    return [s for s in ("vocals", "drums") if s in stems or (s == "drums" and "bass" in stems)]


class Net:
    def __init__(self, path):
        import onnxruntime as ort
        o = ort.SessionOptions()
        o.intra_op_num_threads = o.inter_op_num_threads = 1
        o.add_session_config_entry("session.set_denormal_as_zero", "1")
        self.sess = ort.InferenceSession(str(path), o, providers=["CPUExecutionProvider"])
        ins, value = self.sess.get_inputs(), ort.OrtValue.ortvalue_from_numpy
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

    def run(self, x):
        """x: (2, hops * HOP) -> the same shape. Running hop k completes hop k - 1."""
        for s in self.state:
            for a in s.values():
                a[...] = 0
        hops = x.shape[1] // HOP
        out = np.zeros_like(x)
        for k in range(hops + 1):
            self.audio[...] = x[:, k * HOP:(k + 1) * HOP].reshape(self.audio.shape) if k < hops else 0
            self.sess.run_with_iobinding(self.bindings[k % 2])
            if k:
                out[:, (k - 1) * HOP:k * HOP] = self.result[0, 0]
        return out


def masked(mix, nets, stems):
    """Each stem as the sound itself times its share (the soft masks of live_separate.py). mix: (2, n)."""
    n = mix.shape[1]
    win = np.sqrt(0.5 - 0.5 * np.cos(2 * np.pi * np.arange(MASK_N) / MASK_N)).astype(np.float32)
    pad = lambda a: np.pad(a, ((0, 0), (MASK_N, MASK_N + (-n) % STEP)))       # noqa: E731
    frames = lambda a: np.lib.stride_tricks.sliding_window_view(pad(a), MASK_N, axis=1)[:, ::STEP] * win      # noqa: E731
    M = np.fft.rfft(frames(mix))
    S = {k: np.fft.rfft(frames(v)) for k, v in nets.items()}
    rest = np.abs(M - sum(S.values()))
    size = {k: np.abs(v) for k, v in S.items()}
    total = sum(size.values()) + rest + 1e-12
    low = np.clip(4.5 - np.arange(M.shape[-1]), 0, 1).astype(np.float32)      # up to about 170 Hz
    share = dict(size)
    if "bass" not in share:
        share["bass"], rest = rest * low, rest * (1 - low)
    share["other"] = rest
    out = {}
    for s in stems:
        y = np.fft.irfft(share[s] / total * M, MASK_N).astype(np.float32) * win * 0.5
        a = np.zeros((2, n + 2 * MASK_N + (-n) % STEP), np.float32)
        for q in range(MASK_N // STEP):                                       # windows that do not overlap, in one go
            part = y[:, q::MASK_N // STEP]
            m = part.shape[1] * MASK_N
            a[:, q * STEP:q * STEP + m] += part.reshape(2, m)
        out[s] = a[:, MASK_N:MASK_N + n]
    return out


class Pieces:
    def __init__(self, models, threads):
        self.models, self.local = str(models), threading.local()
        self.pool = ThreadPoolExecutor(threads, initializer=self._load)

    def _load(self):
        self.local.nets = {m: Net(f"{self.models}/{m}.onnx") for m in ("vocals", "drums")}

    def submit(self, x, lead, stems):
        return self.pool.submit(self._run, x, lead, stems)

    def stems(self, x, lead, stems):
        return self.submit(x, lead, stems).result()

    def _run(self, x, lead, stems):
        nets, stems = self.local.nets, [s for s in STEMS if s in stems]
        n, names = x.shape[1], needed(stems)
        for m in names:
            if m not in nets:
                nets[m] = Net(f"{self.models}/{m}.onnx")
        x = np.pad(x, ((0, 0), (0, -n % HOP)))
        y = masked(x, {m: nets[m].run(x) for m in names}, stems)
        return {s: v[:, lead:n] for s, v in y.items()}


def from_pcm(b):
    return np.frombuffer(b, "<i2").reshape(-1, 2).T.astype(np.float32) / 32768


def to_pcm(v):
    return (np.clip(v.T, -1, 1) * 32767).astype("<i2").tobytes()


def serve(models, threads):
    pieces, lock, src, out = Pieces(models, threads), threading.Lock(), sys.stdin.buffer, sys.stdout.buffer

    def answer(o, body=b""):
        with lock:
            out.write(json.dumps(o).encode() + b"\n" + body)
            out.flush()

    def done(q, stems, f):
        try:
            y = f.result()
            body = b"".join(to_pcm(y[s]) for s in stems)
        except Exception as e:                                                # noqa: BLE001
            return answer({"id": q["id"], "error": str(e) or "the separator failed"})
        answer({"id": q["id"], "bytes": len(body)}, body)

    while True:
        line = src.readline()
        if not line:
            break
        q = json.loads(line)
        x = from_pcm(src.read(q["bytes"]))
        stems = [s for s in STEMS if s in q["stems"]]
        pieces.submit(x, q["lead"], stems).add_done_callback(lambda f, q=q, stems=stems: done(q, stems, f))
    os._exit(0)                                                               # nobody listens any more


if __name__ == "__main__":
    if os.name == "nt":                                                       # whatever plays goes first
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)
    serve(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 3)
