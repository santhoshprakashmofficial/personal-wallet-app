"""Entry point. Vercel and gunicorn load `app`; `python app.py` runs it on your computer."""
import os

from wallet import create_app

app = create_app()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 5000)))
