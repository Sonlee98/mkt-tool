"""Install the pinned visual review model into the user's local cache."""
import hashlib
import os
from pathlib import Path
import tempfile
from urllib.request import urlopen

REVISION = "1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5"
MODEL = "onnx-community/nsfw_image_detection-ONNX"
EXPECTED = "bdc941491cd09ae75c5f40b038a5cd64482fa4e2b5297747323c5cda31303920"
CACHE = Path(os.environ.get("PANDAWIND_MODEL_DIR", Path.home() / ".cache" / "pandawind" / REVISION))

def install():
    CACHE.mkdir(parents=True, exist_ok=True)
    target = CACHE / "model_int8.onnx"
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == EXPECTED:
        return
    url = f"https://huggingface.co/{MODEL}/resolve/{REVISION}/onnx/model_int8.onnx"
    with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as output:
        temp = Path(output.name)
    try:
        digest = hashlib.sha256()
        with urlopen(url, timeout=90) as response, temp.open("wb") as output:
            while chunk := response.read(1024 * 1024):
                output.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != EXPECTED:
            raise ValueError("Model checksum mismatch")
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)

if __name__ == "__main__":
    install()
    print("Visual review model ready:", CACHE)
