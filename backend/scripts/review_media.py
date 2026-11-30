"""Inspect local creative frames on CPU. stdout is one JSON result."""
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import warnings

from setup_media_review import CACHE


def run(args, data=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)


def frames(path, kind):
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 32_000_000
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    if kind == "IMAGE":
        with Image.open(path, formats=["PNG", "JPEG", "WEBP"]) as image:
            image.thumbnail((1400, 1400))
            yield ImageOps.exif_transpose(image).convert("RGB")
        return
    import imageio_ffmpeg
    base = [imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner", "-protocol_whitelist", "file,pipe",
            "-f", "mov", "-threads", "1"]
    info = run(base + ["-i", str(path)])
    match = re.search(rb"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", info.stderr)
    if not match:
        raise ValueError("video duration")
    h, m, sec = map(float, match.groups())
    duration = h * 3600 + m * 60 + sec
    for t in ([0] if duration < 1 else [0, duration * .4, duration * .8]):
        shot = run(base + ["-ss", str(t), "-i", str(path), "-map", "0:v:0", "-frames:v", "1", "-an",
                           "-vf", "scale=1024:1024:force_original_aspect_ratio=decrease", "-threads", "1",
                           "-f", "image2pipe", "-vcodec", "png", "pipe:1"])
        shot.check_returncode()
        with Image.open(io.BytesIO(shot.stdout)) as image:
            yield image.convert("RGB")


def inspect(path, kind):
    import numpy as np
    import onnxruntime as ort
    from PIL import Image
    model = CACHE / "model_int8.onnx"
    if not model.is_file():
        return {"complete": False, "reason": "Missing local ONNX model"}
    ocr = shutil.which("tesseract") or os.environ.get("TESSERACT_CMD") or r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if not Path(ocr).is_file():
        return {"complete": False, "reason": "Missing Tesseract OCR"}
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
    peak, hits, count = 0., set(), 0
    for frame in frames(path, kind):
        pixels = np.asarray(frame.resize((224, 224), Image.Resampling.BILINEAR), dtype=np.float32)
        tensor = (pixels / 127.5 - 1).transpose(2, 0, 1)[None, ...]
        logits = session.run(["logits"], {"pixel_values": tensor})[0][0]
        probs = np.exp(logits - logits.max())
        score = float(probs[1] / probs.sum())
        if not np.isfinite(score):
            raise ValueError("invalid model output")
        peak = max(peak, score)
        data = io.BytesIO()
        frame.save(data, format="PNG")
        words = run([ocr, "stdin", "stdout", "-l", "eng", "--psm", "11"], data.getvalue())
        words.check_returncode()
        hits.update(re.findall(r"\b(?:weapons?|explosives?|gambling|casino|betting)\b", words.stdout.decode("utf-8").lower()))
        count += 1
    return {"complete": True, "frames": count, "score": peak, "terms": sorted(hits)}


if __name__ == "__main__":
    try:
        result = inspect(Path(sys.argv[1]).resolve(strict=True), sys.argv[2])
    except Exception as error:
        result = {"complete": False, "reason": "Media inspection unavailable (" + type(error).__name__ + ")"}
    print(json.dumps(result))
