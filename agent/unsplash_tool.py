from io import BytesIO
import os
from pathlib import Path
import re
from urllib.parse import urlparse
import uuid
from PIL import Image
import requests

UNSPLASH_SEARCH_URL = "https://api.unsplash.com/search/photos"
MAX_IMAGE_BYTES = 5 * 1024 * 1024
REQUEST_TIMEOUT_SEC = 10
VALID_ORIENTATIONS = {"portrait", "landscape", "squarish"}
ASSETS_DIR = Path(__file__).resolve().parent.parent / "backend" / "data" / "poster-assets"
UNSAFE_TERMS_RE = re.compile(
    r"\b(?:people|person|faces?|portraits?|woman|man|girl|boy|child|brand|logo|nike|apple|watermark|text|letters?)\b",
    re.IGNORECASE,
)


def sanitize_photo_query(query: str) -> str:
    cleaned = UNSAFE_TERMS_RE.sub(" ", str(query or ""))
    cleaned = re.sub(r"[^a-zA-Z0-9\s-]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or "cozy fairy lights evening"


def _orientation_matches(width: int, height: int, orientation: str) -> bool:
    if width <= 0 or height <= 0:
        return False
    if orientation == "portrait":
        return height > width
    if orientation == "landscape":
        return width > height
    return 0.8 <= (width / height) <= 1.25


def _validate_image_bytes(data: bytes) -> bytes:
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Unsplash image exceeded 5 MB limit or was empty.")
    is_magic_valid = (
        data.startswith(b"\xff\xd8\xff")
        or data.startswith(b"\x89PNG\r\n\x1a\n")
        or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    )
    if not is_magic_valid:
        raise ValueError("Downloaded file did not have valid image magic bytes.")
    with Image.open(BytesIO(data)) as img:
        img.verify()
    with Image.open(BytesIO(data)) as img:
        rgb = img.convert("RGB")
        output = BytesIO()
        rgb.save(output, format="JPEG", quality=90)
        return output.getvalue()


def _unsplash_headers(api_key: str) -> dict[str, str]:
    return {
        "Authorization": f"Client-ID {api_key}",
        "Accept-Version": "v1",
        "Accept": "application/json",
    }


def search_design_photo(query: str, orientation: str = "portrait") -> dict[str, str]:
    """Search Unsplash for a clean background photo and cache it locally."""
    api_key = (os.getenv("UNSPLASH_ACCESS_KEY") or "").strip()
    if not api_key:
        raise RuntimeError("UNSPLASH_ACCESS_KEY is not configured.")

    safe_orientation = orientation if orientation in VALID_ORIENTATIONS else "portrait"
    safe_query = sanitize_photo_query(query)
    resp = requests.get(
        UNSPLASH_SEARCH_URL,
        params={"query": safe_query, "orientation": safe_orientation, "per_page": 5},
        headers=_unsplash_headers(api_key),
        timeout=REQUEST_TIMEOUT_SEC,
    )
    resp.raise_for_status()
    results = resp.json().get("results") or []

    def candidate_rank(item: dict) -> tuple[int, int]:
        width = int(item.get("width") or 0)
        height = int(item.get("height") or 0)
        return (1 if _orientation_matches(width, height, safe_orientation) else 0, width * height)

    filtered = []
    for item in results:
        desc = f"{item.get('alt_description') or ''} {item.get('description') or ''}"
        regular_url = (item.get("urls") or {}).get("regular") or ""
        parsed = urlparse(regular_url)
        if UNSAFE_TERMS_RE.search(desc):
            continue
        if parsed.scheme != "https" or parsed.hostname != "images.unsplash.com":
            continue
        filtered.append(item)

    if not filtered:
        raise RuntimeError("Unsplash returned no suitable non-people design images.")

    chosen = max(filtered, key=candidate_rank)
    image_resp = requests.get(chosen["urls"]["regular"], timeout=REQUEST_TIMEOUT_SEC)
    image_resp.raise_for_status()
    jpeg_bytes = _validate_image_bytes(image_resp.content)

    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    target_path = ASSETS_DIR / f"{uuid.uuid4()}.jpg"
    target_path.write_bytes(jpeg_bytes)

    user = chosen.get("user") or {}
    links = chosen.get("links") or {}
    user_links = user.get("links") or {}
    return {
        "path": str(target_path),
        "photographer": str(user.get("name") or user.get("username") or "Unsplash contributor"),
        "photographerUrl": str(user_links.get("html") or "https://unsplash.com/"),
        "unsplashUrl": str(links.get("html") or "https://unsplash.com/"),
        "downloadLocation": str(links.get("download_location") or ""),
    }


def trigger_unsplash_download(download_location: str) -> bool:
    """Ping Unsplash downloadLocation once when a photo is actually used in a poster."""
    api_key = (os.getenv("UNSPLASH_ACCESS_KEY") or "").strip()
    if not api_key or not download_location:
        return False
    parsed = urlparse(download_location)
    if parsed.scheme != "https" or parsed.hostname != "api.unsplash.com":
        return False
    resp = requests.get(
        download_location,
        headers=_unsplash_headers(api_key),
        timeout=REQUEST_TIMEOUT_SEC,
    )
    resp.raise_for_status()
    return True
