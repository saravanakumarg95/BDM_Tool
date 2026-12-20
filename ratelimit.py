"""Small in-memory rate limiter (sliding window). One process only: counts reset when the app restarts,
and several app processes would each keep their own counts. Use Redis or similar for that."""
import math
import threading
import time
from collections import deque
from functools import wraps

from flask import jsonify, request


class Limiter:
    def __init__(self):
        self._hits = {}
        self._lock = threading.Lock()

    def hit(self, key, limit, window):
        """Record one request for key. Return 0 if allowed, else seconds until the next one is allowed."""
        now = time.monotonic()
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - window:
                hits.popleft()
            if len(hits) >= limit:
                return max(1, math.ceil(hits[0] + window - now))
            hits.append(now)
            if len(self._hits) > 10000:  # drop idle keys so memory stays bounded
                for k in [k for k, q in self._hits.items() if not q or q[-1] <= now - 3600]:
                    del self._hits[k]
            return 0

    def blocked(self, key, limit, window):
        """Like hit, but records nothing: 0 if key is under its limit, else seconds until it is."""
        now = time.monotonic()
        with self._lock:
            recent = [t for t in self._hits.get(key, ()) if t > now - window]
            if len(recent) < limit:
                return 0
            return max(1, math.ceil(recent[-limit] + window - now))

    def reset(self, key):
        with self._lock:
            self._hits.pop(key, None)


limiter = Limiter()


def client_key():
    """The logged-in session if there is one, else the caller's IP address."""
    return request.headers.get("X-Token") or request.remote_addr or "unknown"


def too_many(retry_after, message="Too many requests"):
    response = jsonify({"error": f"{message}. Try again in {retry_after} seconds."})
    response.status_code = 429
    response.headers["Retry-After"] = str(retry_after)
    return response


def limit(name, count, window, key=client_key, message="Too many requests"):
    """Allow at most count calls per window seconds to this route for each key."""
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            wait = limiter.hit(f"{name}:{key()}", count, window)
            if wait:
                return too_many(wait, message)
            return fn(*args, **kwargs)
        return wrapper
    return decorator
