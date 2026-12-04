"""Identity of one public LinkedIn job posting."""

import re
from urllib.parse import urlsplit


def linkedin_posting_id(url):
    if (not isinstance(url, str) or len(url) > 4096 or "\\" in url
            or any(ord(char) <= 32 or ord(char) == 127 for char in url)):
        return None
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
    except ValueError:
        return None
    if (parts.scheme != "https" or parts.netloc != host
            or re.fullmatch(r"(?:[a-z0-9-]+\.)*linkedin\.com", host) is None):
        return None
    match = re.fullmatch(r"/jobs/view/(?:[A-Za-z0-9_-]+-)?([0-9]{1,30})/?", parts.path)
    return match[1] if match else None
