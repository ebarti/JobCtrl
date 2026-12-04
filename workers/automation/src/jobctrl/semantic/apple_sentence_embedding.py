"""Access the installed English sentence embedding through Apple's public NLEmbedding SDK."""

from __future__ import annotations

import ctypes as c
from array import array
from contextlib import contextmanager
import math
import platform
from threading import Lock


class EmbeddingUnavailable(Exception):
    """The host cannot supply a complete local semantic vector."""


def passages(text):
    # Bound the sentence-model input and include the entire source, including the tail of long JDs.
    # Split near whitespace when possible. This is input segmentation, not a matching rule.
    start = 0
    while start < len(text):
        end = min(start + 192, len(text))
        if end < len(text):
            split = max(text.rfind(delimiter, start, end) for delimiter in (" ", "\n", "\t"))
            if split >= start + 96:
                end = split + 1
        yield text[start:end]
        start = end


class AppleSentenceEmbedding:
    def __init__(self):
        if platform.system() != "Darwin":
            raise EmbeddingUnavailable
        self._framework = c.CDLL("/System/Library/Frameworks/NaturalLanguage.framework/NaturalLanguage")
        objc = c.CDLL("/usr/lib/libobjc.A.dylib")
        objc.objc_getClass.argtypes = [c.c_char_p]
        objc.objc_getClass.restype = c.c_void_p
        objc.sel_registerName.argtypes = [c.c_char_p]
        objc.sel_registerName.restype = c.c_void_p

        def method(selector, result, *arguments):
            # objc_msgSend needs the exact C signature at each call site on arm64.
            send = c.CFUNCTYPE(result, c.c_void_p, c.c_void_p, *arguments)(("objc_msgSend", objc))
            sel = objc.sel_registerName(selector.encode("ascii"))
            return lambda receiver, *values: send(receiver, sel, *values)

        ptr = c.c_void_p
        embedding_class = objc.objc_getClass(b"NLEmbedding")
        selector = objc.sel_registerName(b"sentenceEmbeddingForLanguage:")
        if not embedding_class or not method("respondsToSelector:", c.c_bool, ptr)(embedding_class, selector):
            raise EmbeddingUnavailable
        self._pool = objc.objc_getClass(b"NSAutoreleasePool")
        self._new = method("new", ptr)
        self._drain = method("drain", None)
        self._string = objc.objc_getClass(b"NSString")
        self._alloc = method("alloc", ptr)
        self._init_bytes = method("initWithBytes:length:encoding:", ptr, c.c_char_p, c.c_size_t, c.c_size_t)
        self._release = method("release", None)
        self._get_vector = method("getVector:forString:", c.c_bool, c.POINTER(c.c_float), ptr)
        self._lock = Lock()
        with self._autorelease_pool(), self._ns_string("en") as language:
            embedding = method("sentenceEmbeddingForLanguage:", ptr, ptr)(embedding_class, language)
            if not embedding:
                raise EmbeddingUnavailable
            self.dimension = method("dimension", c.c_size_t)(embedding)
            revision = method("revision", c.c_size_t)(embedding)
            if not 0 < self.dimension <= 8192:
                raise EmbeddingUnavailable
            self._model = method("retain", ptr)(embedding)
        self.version = f"apple-nl-sentence-en-{revision}/{self.dimension}/macos-{platform.mac_ver()[0]}/mean-192-v1"

    @contextmanager
    def _autorelease_pool(self):
        pool = self._new(self._pool)
        try:
            yield
        finally:
            self._drain(pool)

    @contextmanager
    def _ns_string(self, text):
        data = text.encode("utf-8")
        # NSUTF8StringEncoding = 4. Explicit length preserves embedded NULs.
        value = self._init_bytes(self._alloc(self._string), data, len(data), 4)
        if not value:
            raise EmbeddingUnavailable
        try:
            yield value
        finally:
            self._release(value)

    def encode(self, text):
        summed = [0.0] * self.dimension
        buffer = (c.c_float * self.dimension)()
        with self._lock, self._autorelease_pool():
            for chunk in passages(text):
                if not chunk.strip():
                    continue
                with self._ns_string(chunk) as value:
                    if not self._get_vector(self._model, buffer, value):
                        raise EmbeddingUnavailable
                weight = len(chunk)
                for index, value in enumerate(buffer):
                    summed[index] += value * weight
        length = math.hypot(*summed)
        if not math.isfinite(length) or length == 0:
            raise EmbeddingUnavailable
        return array("f", (value / length for value in summed))
