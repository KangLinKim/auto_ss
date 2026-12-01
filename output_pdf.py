import fitz
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

MARKS_DIR = Path(__file__).resolve().parent / "marks"


def annotated_image(image, problems, font_path):
    result = image.convert("RGB").copy()
    draw = ImageDraw.Draw(result)
    size = max(18, image.width // 42)
    width, height = image.size
    for problem in problems:
        x, y = problem.marker.x * width, problem.marker.y * height
        if problem.verdict in ("correct", "incorrect"):
            path = MARKS_DIR / ("O.png" if problem.verdict == "correct" else "X.png")
            with Image.open(path) as source:
                mark = source.convert("RGBA")
            bounds = mark.getchannel("A").getbbox()
            if not bounds:
                raise ValueError(f"표시 이미지가 비어 있습니다: {path.name}")
            mark = mark.crop(bounds)
            target_width = max(1, round(width * 0.125))
            target_height = max(1, round(mark.height * target_width / mark.width))
            if target_height > height:
                target_width = max(1, round(target_width * height / target_height))
                target_height = height
            mark = mark.resize((target_width, target_height), Image.Resampling.LANCZOS)
            left = round(min(max(0, x - target_width / 2), width - target_width))
            top = round(min(max(0, y - target_height / 2), height - target_height))
            result.paste(mark, (left, top), mark)
            if problem.verdict == "correct":
                continue
            x = min(width - 1, left + target_width)
            y = top
            label = problem.evaluation
        else:
            label = "?"
        font = ImageFont.truetype(font_path, size)
        lines = []
        current = ""
        for character in label:
            candidate = current + character
            if character == "\n" or draw.textbbox((0, 0), candidate, font=font)[2] > width - 4:
                if current:
                    lines.append(current)
                current = "" if character == "\n" else character
            else:
                current = candidate
        if current:
            lines.append(current)
        text = "\n".join(lines)
        if text:
            bounds = draw.multiline_textbbox((0, 0), text, font=font, spacing=2)
            text_width, text_height = bounds[2] - bounds[0], bounds[3] - bounds[1]
            if text_width > width or text_height > height:
                raise ValueError("평가가 이미지에 비해 너무 깁니다. 평가를 짧게 수정하세요.")
            x = min(max(0, x), width - text_width) - bounds[0]
            y = min(max(0, y), height - text_height) - bounds[1]
            draw.multiline_text((x, y), text, font=font, fill="red", spacing=2)
        if problem.verdict == "incorrect" and problem.underline:
            line = problem.underline
            draw.line((line.start.x * width, line.start.y * height,
                       line.end.x * width, line.end.y * height),
                      fill="red", width=max(2, width // 500))
    return result


def write_pdf(path, images, analyses, font_path):
    document = fitz.open()
    try:
        for image, analysis in zip(images, analyses, strict=True):
            import io
            buffer = io.BytesIO()
            annotated_image(image, analysis.problems, font_path).save(buffer, format="PNG")
            page = document.new_page(width=image.width * 72 / 144, height=image.height * 72 / 144)
            page.insert_image(page.rect, stream=buffer.getvalue())
        document.save(path)
    finally:
        document.close()
