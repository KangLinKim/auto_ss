import io
import re

from matplotlib.mathtext import math_to_image
from PIL import Image


MATH_DELIMITERS = re.compile(r"(\$\$.*?\$\$|\$[^$\n]+\$|\\\(.*?\\\)|\\\[.*?\\\])", re.DOTALL)
MATH_HINT = re.compile(r"[=+^_<>]|\\[a-zA-Z]+")


def solution_parts(solution):
    for index, piece in enumerate(MATH_DELIMITERS.split(solution)):
        if not piece:
            continue
        if index % 2:
            yield True, piece[2:-2] if piece.startswith(("$$", r"\(", r"\[")) else piece[1:-1]
        else:
            for line in piece.splitlines(keepends=True):
                if MATH_HINT.search(line) and not re.search(r"[가-힣]", line):
                    yield True, line.rstrip("\n")
                    if line.endswith("\n"):
                        yield False, "\n"
                else:
                    yield False, line


def render_formula(formula):
    buffer = io.BytesIO()
    math_to_image(f"${formula}$", buffer, dpi=120, format="png")
    buffer.seek(0)
    with Image.open(buffer) as image:
        return image.convert("RGBA")
