import os
import re
import time

UUID_V7_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)

_last_timestamp = 0
_sequence = 0


def uuidv7() -> str:
    global _last_timestamp, _sequence
    ts = int(time.time() * 1000)
    if ts <= _last_timestamp:
        ts = _last_timestamp
        _sequence += 1
        if _sequence > 0x0FFF:
            ts += 1
            _sequence = 0
    else:
        _last_timestamp = ts
        _sequence = 0

    b = bytearray(os.urandom(16))
    for i in range(6):
        b[5 - i] = (ts >> (8 * i)) & 0xFF
    b[6] = 0x70 | ((_sequence >> 8) & 0x0F)
    b[7] = _sequence & 0xFF
    b[8] = (b[8] & 0x3F) | 0x80
    h = b.hex()
    return f"{h[0:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def is_uuid_v7(value: object) -> bool:
    return isinstance(value, str) and bool(UUID_V7_RE.match(value))
