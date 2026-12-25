"""
Takes one or more stems out of a whole song, for a song that is dropped on a deck without having been split
(webapp/js/decks.js). The networks and the soft masks are those of Live separate (live_separate.py: StemgenRT by
sweetspotsoundsystem, CC BY-NC-SA 4.0, NON-COMMERCIAL use only), but not in real time: the song is cut into pieces that
several processor cores work on at once, from its beginning on. Only the networks the wanted stems need are run.

    python quick_separate.py song.wav out_folder models_folder vocals,drums [threads]

song.wav: 16-bit stereo at 44.1 kHz. Before anything else the drums of 16 seconds are written to out_folder/beat.wav,
from where the low end comes in: its kick says where the beats are, which a bass between them hides in the whole sound
(djmash.js kicked). Then out_folder/<stem>.wav, each as long as the song from the start and filled as it goes; no stems
("-"): only the beat. It says how far it is, a line at a time: BEAT <from, seconds>, PROGRESS <seconds done> <seconds in
all> ..., then DONE; or ERROR <why>.
"""
import os
import sys
import threading
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np  # noqa: E402

HOP, RATE, MASK_N, STEP = 128, 44100, 1024, 256
PIECE = 10 * RATE // HOP                 # hops
BEAT_S = 16
WARM = 3 * RATE // 2 // HOP                   # a piece begins this much earlier: the networks have a memory
STEMS = ("vocals", "drums", "bass", "other")


def needed(stems):
    """Other is the sound without the three, so it takes all of them."""
    return ["vocals", "drums", "bass"] if "other" in stems else [s for s in STEMS[:3] if s in stems]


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
    out = {}
    for s in stems:
        y = np.fft.irfft((size[s] if s in size else rest) / total * M, MASK_N).astype(np.float32) * win * 0.5
        a = np.zeros((2, n + 2 * MASK_N + (-n) % STEP), np.float32)
        for q in range(MASK_N // STEP):                                       # windows that do not overlap, in one go
            part = y[:, q::MASK_N // STEP]
            m = part.shape[1] * MASK_N
            a[:, q * STEP:q * STEP + m] += part.reshape(2, m)
        out[s] = a[:, MASK_N:MASK_N + n]
    return out


def main(src, out, models, stems, threads):
    stems = [s for s in STEMS if s in stems]
    with wave.open(src) as w:
        if w.getnchannels() != 2 or w.getsampwidth() != 2 or w.getframerate() != RATE:
            raise ValueError("not a 16-bit stereo song at 44.1 kHz")
        n = w.getnframes()
        x = np.frombuffer(w.readframes(n), "<i2").reshape(-1, 2).T.astype(np.float32) / 32768
    n = x.shape[1]
    hops = -(-n // HOP)
    x = np.pad(x, ((0, 0), (0, hops * HOP - n)))
    names, local = needed(stems), threading.local()
    Path(out).mkdir(parents=True, exist_ok=True)

    def create(s, frames):
        with wave.open(f"{out}/{s}.wav", "wb") as w:
            w.setnchannels(2), w.setsampwidth(2), w.setframerate(RATE)
            w.writeframes(bytes(4 * frames))
        return open(f"{out}/{s}.wav", "r+b")

    b0 = low_end(x[:, :n]) // HOP
    b1 = min(hops, b0 + BEAT_S * RATE // HOP)
    files = {s: create(s, n) for s in stems}                                  # as long as the song from the start
    files["beat"] = create("beat", (b1 - b0) * HOP)

    def piece(job):
        a, b, models_, wanted = job
        if not hasattr(local, "nets"):
            local.nets = {}
        for m in models_:
            if m not in local.nets:
                local.nets[m] = Net(f"{models}/{m}.onnx")
        a0, z = max(0, a - WARM), min(hops, b + MASK_N // HOP)                # and a little later, for the windows
        mix = x[:, a0 * HOP:z * HOP]
        y = masked(mix, {m: local.nets[m].run(mix) for m in models_}, wanted)
        return a, b, {s: v[:, (a - a0) * HOP:(b - a0) * HOP] for s, v in y.items()}

    def write(name, at, v):
        files[name].seek(44 + 4 * at)
        files[name].write((np.clip(v.T, -1, 1) * 32767).astype("<i2").tobytes())
        files[name].flush()

    part = -(-(b1 - b0) // threads)                                          # one for each core: this is waited for
    beat = [(a, min(b1, a + part), ["drums"], ["drums"]) for a in range(b0, b1, part)]
    rest = [(a, min(hops, a + PIECE), names, stems) for a in range(0, hops, PIECE)] if stems else []
    with ThreadPoolExecutor(threads) as pool:
        for i, (a, b, y) in enumerate(pool.map(piece, beat + rest)):          # in order: what is said to be done is
            if i < len(beat):
                write("beat", (a - b0) * HOP, y["drums"])
                if i == len(beat) - 1:
                    print(f"BEAT {b0 * HOP / RATE:.6f}", flush=True)
                continue
            for s, v in y.items():
                write(s, a * HOP, v[:, :n - a * HOP])
            print(f"PROGRESS {min(n, b * HOP) / RATE:.1f} {n / RATE:.1f}", flush=True)
    for f in files.values():
        f.close()
    print("DONE", flush=True)


def low_end(x):
    """Where the low end comes in for good, in samples, a little earlier: from there on it is louder than half of what it
    usually is, for eight seconds."""
    step = RATE // 10
    m = x.mean(0)
    m = m[:len(m) // step * step].reshape(-1, step)
    if len(m) < 10 * BEAT_S:
        return 0
    e = np.sqrt((np.abs(np.fft.rfft(m * np.hanning(step))[:, 4:14]) ** 2).sum(1))              # 40 to 130 Hz
    e = np.convolve(e, np.ones(10) / 10, "same")
    on = np.convolve(e > 0.5 * np.percentile(e, 75), np.ones(80), "valid") >= 72
    first = int(np.argmax(on)) if on.any() else len(m) // 3
    return max(0, min(first - 20, len(m) - 10 * BEAT_S)) * step


if __name__ == "__main__":
    if os.name == "nt":                                                       # whatever plays goes first
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)
    try:
        main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4].split(","), int(sys.argv[5]) if len(sys.argv) > 5 else 3)
    except Exception as e:
        print(f"ERROR {e}", flush=True)
        sys.exit(1)
