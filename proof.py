import hashlib, hmac, io, math
import cv2, numpy as np, qrcode

SECRET = b"demo-only-secret"  # a real deployment keeps this out of the repo
RADIUS_M = 100

def token(code):
    return f"BEAT:{code}:{hmac.new(SECRET, code.encode(), hashlib.sha256).hexdigest()[:10]}"

def sticker(code):
    buf = io.BytesIO()
    qrcode.make(token(code)).save(buf, format="PNG")
    return buf.getvalue()

def read_qr(image_bytes):
    img = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)
    if img is None:  # not an image OpenCV can read (or an empty upload)
        return None
    for detector in (cv2.QRCodeDetector(), cv2.QRCodeDetectorAruco()):
        text = detector.detectAndDecode(img)[0]
        if text:
            return text
    return ""

def distance_m(lat1, lon1, lat2, lon2):
    a, b, c, d = map(math.radians, (lat1, lon1, lat2, lon2))
    h = math.sin((c - a) / 2) ** 2 + math.cos(a) * math.cos(c) * math.sin((d - b) / 2) ** 2
    return 12742000 * math.asin(math.sqrt(h))
