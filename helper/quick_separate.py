"""
Stems out of a few seconds of a song, as soon as they are asked for: what a deck of the Decks plays of a song that was
never split is separated while it plays, a little ahead of what is heard (webapp/js/decklive.js decides which seconds).
The networks and the soft masks are those of Live separate (live_separate.py: StemgenRT by sweetspotsoundsystem,
CC BY-NC-SA 4.0, NON-COMMERCIAL use only). Nothing is written to the disk.

    Pieces(models_folder, threads).stems(x, lead, wanted, light)  ->  {stem: (2, n)}     x: (2, lead + n) at 44.1 kHz; the
        first `lead` samples only warm the networks up, which have a memory. Several at once run on a processor core each.
        light: quicker, as in the Light mode of Live separate: the bass is only what is low in what voice and drums leave over.

    python quick_separate.py models_folder [threads]
        reads a line of JSON {"id", "bytes", "lead", "stems", "light"} and that many bytes (16-bit stereo) at a time, and
        answers each, in any order, with a line {"id", "bytes"} and the wanted stems one after another, or {"id", "error"}.

The networks are made to hear 128 samples at a time and to remember what came before (class Net): for sound that comes in as it
is played there is no other way. Here a few seconds are known at once. So their weights are laid out anew, in a file beside them,
as a network that takes all of a piece in one go (lay_out, class Long). What comes out is the same, more than 100 dB down, four
times as fast; the matrices need not be cut to 8 bit for it, which is heard in the other one.
"""
import base64
import json
import os
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np  # noqa: E402

HOP, RATE, MASK_N, STEP = 128, 44100, 1024, 256
STEMS, NETS = ("vocals", "drums", "bass", "other"), ("vocals", "drums", "bass")
LAID_OUT = "2"                                                                # of another number: laid out anew
AT_ONCE = 86                                                                  # hops in one run, a quarter of a second: longer is not quicker, but takes more memory


def needed(stems, light=False):
    """The networks to run for these stems."""
    if tuple(stems) == ("bass",):
        return ["bass"]
    if "other" in stems:
        return ["vocals", "drums"] if light else list(NETS)
    return [s for s in NETS if (s in stems and not (light and s == "bass")) or (light and s == "drums" and "bass" in stems)]


# ------------------------------------------------- a network for a whole piece --

def weights(path, net):
    """{name: array} of what the network at `path` knows, whose matrices may have been cut to 8 bit."""
    import onnx
    from onnx import numpy_helper
    g = onnx.load(str(path)).graph
    raw = {i.name: numpy_helper.to_array(i) for i in g.initializer}
    raw.update({n.output[0]: numpy_helper.to_array(n.attribute[0].t) for n in g.node
                if n.op_type == "Constant" and n.attribute[0].name == "value"})

    def full(name):
        if not name.endswith("_quantized"):
            return raw[name].astype(np.float32)
        b = name[:-len("_quantized")]
        return (raw[name].astype(np.float32) - np.float32(raw[b + "_zero_point"])) * np.float32(raw[b + "_scale"])

    out, own = {}, f"children_by_source.{net}.model."
    for n in raw:
        if not n.startswith("children_by_source."):
            continue
        k = n.split(".model.", 1)[1]
        if n.endswith("_quantized"):                                          # a GRU's matrices were turned over for the 8 bit
            out[k[:-len("_Transposed_quantized")]] = full(n).T
        elif not n.endswith(("_scale", "_zero_point")) and (n.startswith(own) or k not in out):
            out[k] = full(n)
    for n in g.node:
        if n.op_type in ("MatMul", "MatMulInteger") and n.input[1] in raw:
            k = re.sub(r"_quant$", "", n.name).split("/")
            if k[-1] == "MatMul":
                out[k[-2] + ".weight"] = full(n.input[1])
    out.update({k[len("backbone."):]: v for k, v in out.items() if k.startswith("backbone.")})
    return out


def lay_out(src, net, out):
    """The network of the file `src` as one that hears a whole piece: written to `out`."""
    import onnx
    from onnx import TensorProto, helper as h, numpy_helper
    W, nodes, inits, memory = weights(src, net), [], [], []

    def const(a):
        a = np.asarray(a)
        inits.append(numpy_helper.from_array(np.ascontiguousarray(a, np.float32 if a.dtype.kind == "f" else np.int64), f"c{len(inits)}"))
        return inits[-1].name

    def op(kind, *x, out=None, **at):
        nodes.append(h.make_node(kind, list(x), [out or f"t{len(nodes)}"], **at))
        return nodes[-1].output[0]

    def shape(x, *s):
        return op("Reshape", x, const(list(s)))

    def turn(x, *p):
        return op("Transpose", x, perm=list(p))

    def part(x, a, b, axis):
        return op("Slice", x, const([a]), const([b]), const([axis]))

    def linear(x, m):                                                         # a matrix, and what is added to it if there is that
        y, b = op("MatMul", x, const(W[m + ".weight"])), W.get(m + ".bias")
        return y if b is None else op("Add", y, const(b[:, None] if W[m + ".weight"].ndim == 3 else b))

    def silu(x):
        return op("Mul", x, op("Sigmoid", x))

    def norm(x, w):
        level = op("Sqrt", op("Add", op("ReduceMean", op("Mul", x, x), axes=[-1], keepdims=1), const(np.float32(1e-6))))
        return op("Mul", op("Div", x, level), const(W[w + ".weight"]))

    def bands(kind, per):                                                     # (bands of that width, bins each), the lowest first
        r = []
        while f"{kind}.{len(r)}.weight" in W:
            n, ins, _ = W[f"{kind}.{len(r)}.weight"].shape
            r.append((n, ins // per))
        return r

    def encode(x, kind, per):                                                 # (T, 2, bins, per / 2) -> (bands, T, D)
        got, at = [], 0
        for i, (n, w) in enumerate(bands(kind, per)):
            y = shape(part(x, at, at + n * w, 2), 0, 2, n, w, per // 2)
            got.append(linear(shape(turn(y, 2, 0, 1, 3, 4), n, -1, per * w), f"{kind}.{i}"))
            at += n * w
        return op("Concat", *got, axis=0)

    def gru(x, m, wide):                                                      # (T, wide, D), all moments after one another
        D, name = W[m + ".weight_hh_l0"].shape[1], f"h{len(memory)}"
        memory.append((name, wide, D))                                        # what it remembers goes in and comes out

        def order(a):                                                         # reset, update, new -> update, reset, new
            return np.concatenate([a[D:2 * D], a[:D], a[2 * D:]])[None]
        both = np.concatenate([order(W[m + ".bias_ih_l0"]), order(W[m + ".bias_hh_l0"])], 1)
        nodes.append(h.make_node("GRU", [x, const(order(W[m + ".weight_ih_l0"])), const(order(W[m + ".weight_hh_l0"])), const(both),
                                         "", name], [name + "all", "next_" + name], hidden_size=D, linear_before_reset=1))
        return op("Squeeze", name + "all", const([1]))

    count, D = W["band_identity"].shape
    ins = [h.make_tensor_value_info("feats", TensorProto.FLOAT, ["T", 2, 513, 3])]
    x = encode("feats", "encoders", 6)
    long = next((k.split(".")[0] for k in W if re.match(r"(?!encoders|backbone)\w*encoders\.0\.weight", k)), None)
    if long:                                                                  # the bass hears a longer window, too
        ins.append(h.make_tensor_value_info("long", TensorProto.FLOAT, ["T", 2, 2049, 1]))
        x = op("Add", x, encode("long", long, 2))
    x = norm(turn(op("Add", silu(x), const(W["band_identity"][:, None])), 1, 0, 2), "input_norm")          # (T, bands, D)
    for l in range(2):
        x = norm(op("Add", x, gru(x, f"local.{l}", count)), f"local_norm.{l}")
        G = W[f"global_in.{l}.bias"].shape[0]
        g = linear(shape(x, -1, count * D), f"global_in.{l}")
        g = norm(op("Add", g, shape(gru(shape(g, -1, 1, G), f"global_memory.{l}", 1), -1, G)), f"global_norm.{l}")
        x = op("Add", x, shape(linear(g, f"global_out.{l}"), -1, count, D))
    x = silu(linear(turn(x, 1, 0, 2), "mask_hidden"))
    got, at = [], 0
    for i, (n, w) in enumerate(bands("encoders", 6)):
        y = shape(linear(part(x, at, at + n, 0), f"mask_heads.{i}"), n, -1, 2, w, 2)
        got.append(shape(turn(y, 1, 2, 0, 3, 4), -1, 2, n * w, 2))
        at += n
    op("Concat", *got, axis=2, out="mask")
    outs = [h.make_tensor_value_info("mask", TensorProto.FLOAT, ["T", 2, 513, 2])]
    if "waveform_encode.weight" in W:                                         # the drums also have a way past the spectrum
        ins.append(h.make_tensor_value_info("last", TensorProto.FLOAT, ["T", 512]))
        outs.append(h.make_tensor_value_info("wave", TensorProto.FLOAT, ["T", 512]))
        op("MatMul", op("Mul", op("Tanh", linear("last", "waveform_encode")), op("Sigmoid", linear(g, "waveform_gates"))),
           const(W["waveform_decode.weight"]), out="wave")
    ins += [h.make_tensor_value_info(name, TensorProto.FLOAT, [1, wide, D]) for name, wide, D in memory]
    outs += [h.make_tensor_value_info("next_" + name, TensorProto.FLOAT, [1, wide, D]) for name, wide, D in memory]
    m = h.make_model(h.make_graph(nodes, "piece", ins, outs, inits), opset_imports=[h.make_opsetid("", 17)], ir_version=9)
    windows = ("analysis_window", "synthesis.spectral_window", "synthesis.spectral_denominator", "long_analysis_window", "synthesis.window")
    h.set_model_props(m, {"laid out": LAID_OUT, **{k: base64.b64encode(W[k].astype("<f4").tobytes()).decode() for k in windows if k in W}})
    onnx.checker.check_model(m)
    tmp = Path(f"{out}.{os.getpid()}.part")
    onnx.save(m, str(tmp))
    tmp.replace(out)


def session(path):
    import onnxruntime as ort
    o = ort.SessionOptions()
    o.intra_op_num_threads = o.inter_op_num_threads = 1
    o.add_session_config_entry("session.set_denormal_as_zero", "1")
    return ort.InferenceSession(str(path), o, providers=["CPUExecutionProvider"])


class Long:
    """A network that takes all of a piece, half a second in one run. One of them does for any number of threads."""

    def __init__(self, models, net):
        # From the matrices as they were made, where the rig has built them (pd/livesep/build.py), else from those of 8 bit.
        path, src = Path(models) / f"{net}-long.onnx", Path(models).parent / "_build" / f"{net}-float.onnx"
        src = src if src.is_file() else Path(models) / f"{net}.onnx"
        made = path.is_file() and path.stat().st_mtime >= src.stat().st_mtime
        try:
            self.open(path) if made else None
        except Exception:                                                     # noqa: BLE001  half of it, or from before
            made = False
        if not made:
            lay_out(src, net, path)
            self.open(path)

    def open(self, path):
        self.sess = session(path)
        self.ins, about = {i.name: i.shape for i in self.sess.get_inputs()}, self.sess.get_modelmeta().custom_metadata_map
        if about.get("laid out") != LAID_OUT:
            raise ValueError("laid out in another way")
        at = {k: np.frombuffer(base64.b64decode(v), "<f4") for k, v in about.items() if k != "laid out"}
        self.window, self.out_window, self.level = at["analysis_window"], at["synthesis.spectral_window"], at["synthesis.spectral_denominator"]
        self.long_window, self.wave_window = at.get("long_analysis_window"), at.get("synthesis.window")

    def run(self, x):
        """x: (2, hops * HOP) -> the same shape."""
        T, N, L = x.shape[1] // HOP + 1, len(self.window), len(self.long_window) if "long" in self.ins else len(self.window)
        pad = np.pad(x, ((0, 0), (L - HOP, HOP))).astype(np.float32)

        def frames(n):                                                        # (T, 2, n): the last n samples at every hop
            return np.lib.stride_tricks.sliding_window_view(pad[:, L - n:], n, axis=1)[:, ::HOP][:, :T].transpose(1, 0, 2)

        def loud(S):                                                          # how loud the moment is, and every bin beside that
            p = S.real ** 2 + S.imag ** 2
            v = np.sqrt(np.maximum(p.mean((1, 2), keepdims=True), 1e-8))
            return v, np.log1p(np.sqrt(p + 1e-12) / v)
        near, far, last = frames(N), "long" in self.ins and frames(L), "last" in self.ins and frames(2 * HOP)
        y, wave = np.empty((T, 2, 2 * HOP), np.float32), last is not False and np.empty((T, 2, 2 * HOP), np.float32)
        memory = {k: np.zeros(d, np.float32) for k, d in self.ins.items() if re.match(r"h\d", k)}
        for a in range(0, T, AT_ONCE):
            i = slice(a, min(T, a + AT_ONCE))
            X = np.fft.rfft(near[i] * self.window).astype(np.complex64)
            level, lg = loud(X)
            feed = {"feats": np.stack([X.real / level, X.imag / level, lg], -1).astype(np.float32), **memory}
            if "long" in self.ins:
                feed["long"] = loud(np.fft.rfft(far[i] * self.long_window).astype(np.complex64))[1][..., None].astype(np.float32)
            if "last" in self.ins:
                feed["last"] = np.ascontiguousarray(last[i]).reshape(-1, 4 * HOP)
            got = self.sess.run(None, feed)
            y[i] = np.fft.irfft(X * np.ascontiguousarray(got[0]).view(np.complex64)[..., 0], N)[..., -2 * HOP:]
            if "last" in self.ins:
                wave[i] = got[1].reshape(-1, 2, 2 * HOP)
            memory = dict(zip(memory, got[-len(memory):]))
        y *= self.out_window
        s = y[:, :, :HOP].copy()                                              # every hop is the start of one frame and the end of the last
        s[1:] += y[:-1, :, HOP:]
        s /= self.level
        if wave is not False:
            w = wave * self.wave_window
            s += w[:, :, :HOP]
            s[1:] += w[:-1, :, HOP:]
        return s[1:].transpose(1, 0, 2).reshape(2, -1)


# ------------------------------------------------------- 128 samples at a time --

class Net:
    """The networks as they are, where the other way cannot be had. Every thread needs its own."""

    def __init__(self, path):
        import onnxruntime as ort
        self.sess = session(path)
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


def after_others():
    """This thread comes after whatever plays."""
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.SetThreadPriority(ctypes.c_void_p(-2), -1)


class Pieces:
    def __init__(self, models, threads, calm=False):                          # calm: this process has other things to do, too, which go first
        self.models, self.local, self.long, self.lock = Path(models), threading.local(), {}, threading.Lock()
        self.pool = ThreadPoolExecutor(threads, initializer=after_others if calm else None)
        for m in ("vocals", "drums"):                                         # ready before anything is asked for
            self.pool.submit(self._net, m)

    def _net(self, m):
        with self.lock:
            if m not in self.long:
                try:
                    self.long[m] = Long(self.models, m)
                except Exception as e:                                        # noqa: BLE001
                    print(f"quick_separate: {m} goes step by step: {e}", file=sys.stderr, flush=True)
                    self.long[m] = None
        if self.long[m]:
            return self.long[m]
        own = self.local.__dict__
        if m not in own:
            own[m] = Net(self.models / f"{m}.onnx")
        return own[m]

    def submit(self, x, lead, stems, light=False):
        return self.pool.submit(self._run, x, lead, stems, light)

    def stems(self, x, lead, stems, light=False):
        return self.submit(x, lead, stems, light).result()

    def _run(self, x, lead, stems, light):
        stems, n = [s for s in STEMS if s in stems], x.shape[1]
        light = light or isinstance(self._net("vocals"), Net)                 # step by step all three do not keep up with the music
        x = np.pad(x, ((0, 0), (0, -n % HOP)))
        y = masked(x, {m: self._net(m).run(x) for m in needed(stems, light)}, stems)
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
        pieces.submit(x, q["lead"], stems, bool(q.get("light"))).add_done_callback(lambda f, q=q, stems=stems: done(q, stems, f))
    os._exit(0)                                                               # nobody listens any more


if __name__ == "__main__":
    if os.name == "nt":                                                       # whatever plays goes first
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)
    serve(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 3)
