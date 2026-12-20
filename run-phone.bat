python -m venv .venv
call .venv\Scripts\activate
pip install -q -r requirements.txt
if not exist frontend\dist\index.html (cd frontend \& call npm install \& call npm run build \& cd ..)
if exist frontend\public xcopy /E /I /Y frontend\public frontend\dist >nul
set BEAT_PHONE=1
python app.py
