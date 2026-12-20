#!/bin/sh
set -e
python3 -m venv .venv
. .venv/bin/activate
pip install -q -r requirements.txt
[ -f frontend/dist/index.html ] || (cd frontend && npm install && npm run build)
BEAT_PHONE=1 python app.py

