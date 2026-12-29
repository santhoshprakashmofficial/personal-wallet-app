"""Personal wallet: Flask + SQLite or Postgres. One phone number = one account."""
import csv
import hashlib
import hmac
import io
import base64
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.parse
import urllib.request
from datetime import date, timedelta
from functools import wraps

from flask import Flask, Response, g, jsonify, request, send_from_directory, session
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL UNIQUE,
  pw TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  theme TEXT NOT NULL DEFAULT 'emerald', mode TEXT NOT NULL DEFAULT 'auto',
  currency TEXT NOT NULL DEFAULT '₹', budget INTEGER NOT NULL DEFAULT 0,
  ver INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, opening INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS categories(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('expense','income')),
  icon TEXT NOT NULL DEFAULT '•', budget INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS tx(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN('expense','income','transfer')),
  amount INTEGER NOT NULL CHECK(amount>0),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  to_account_id INTEGER REFERENCES accounts(id),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '', day TEXT NOT NULL, created INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS users_name ON users(lower(username));
CREATE INDEX IF NOT EXISTS tx_user_day ON tx(user_id, day);
CREATE TABLE IF NOT EXISTS otps(
  phone TEXT NOT NULL, purpose TEXT NOT NULL, hash TEXT NOT NULL,
  expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(phone, purpose));
CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_key ON events(key, at);
"""

DEFAULT_CATEGORIES = [  # third value is an icon name from static/icons.js
    ("Food", "expense", "food"), ("Groceries", "expense", "cart"), ("Travel", "expense", "travel"),
    ("Bills", "expense", "bill"), ("Rent", "expense", "rent"), ("Shopping", "expense", "bag"),
    ("Health", "expense", "health"), ("Fun", "expense", "fun"), ("Other", "expense", "box"),
    ("Salary", "income", "salary"), ("Business", "income", "trend"), ("Gift", "income", "gift"),
    ("Other income", "income", "coin"),
]
THEMES = {"emerald", "ocean", "plum", "rose", "graphite", "gold", "sapphire", "burgundy", "copper", "aurora"}
MODES = {"auto", "light", "dark"}


class DB:
    """Same SQL on SQLite (your computer, VPS) and Postgres (Vercel). Write placeholders as ?."""

    def __init__(self, path, url=""):
        self.pg = bool(url)
        if self.pg:
            import psycopg
            from psycopg.rows import dict_row
            from psycopg.types.numeric import FloatLoader
            # prepare_threshold=None: required by pooled (PgBouncer) connections such as Neon's
            self.con = psycopg.connect(url, autocommit=True, row_factory=dict_row,
                                       prepare_threshold=None, connect_timeout=10)
            self.con.adapters.register_loader("numeric", FloatLoader)
            self.IntegrityError = psycopg.IntegrityError
        else:
            self.con = sqlite3.connect(path, timeout=10)
            self.con.row_factory = sqlite3.Row
            self.con.execute("PRAGMA foreign_keys=ON")
            self.IntegrityError = sqlite3.IntegrityError

    def execute(self, sql, params=()):
        return self.con.execute(sql.replace("?", "%s") if self.pg else sql, params)

    def transaction(self):
        return self.con.transaction() if self.pg else self.con

    def commit(self):
        if not self.pg:
            self.con.commit()

    def close(self):
        self.con.close()

    def setup(self):
        if self.pg:
            schema = SCHEMA.replace("id INTEGER PRIMARY KEY", "id BIGSERIAL PRIMARY KEY")
            schema = schema.replace("INTEGER", "BIGINT").replace(" COLLATE NOCASE", "")
            with self.con.transaction():  # two cold starts must not create tables at once
                self.con.execute("SELECT pg_advisory_xact_lock(727274)")
                for stmt in filter(str.strip, schema.split(";")):
                    self.con.execute(stmt)
        else:
            self.con.execute("PRAGMA journal_mode=WAL")
            self.con.executescript(SCHEMA)


class Bad(Exception):
    def __init__(self, msg, code=400, **extra):
        super().__init__(msg)
        self.msg, self.code = msg, code
        self.extra = extra

def load_env(path=os.path.join(BASE, ".env")):
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def flag(name, default):
    return os.environ.get(name, default).strip().lower() in ("1", "true", "yes", "on")


# ---------- validation ----------
def norm_phone(raw, cc="91"):
    """All spellings of one number map to the same value, so it can't register twice."""
    s = str(raw or "").strip()
    if not re.fullmatch(r"\+?[\d\s\-()]+", s):
        raise Bad("Enter a valid phone number.")
    d = re.sub(r"\D", "", s)
    if d.startswith("00"):
        d = d[2:]
    elif not s.startswith("+"):
        if len(d) == 11 and d.startswith("0"):
            d = d[1:]
        if len(d) == 10:
            d = cc + d
    if not 11 <= len(d) <= 15 or (d.startswith("91") and len(d) != 12):
        raise Bad("Enter a valid phone number.")
    return d


def clean_text(v, label, limit=60, required=True):
    s = str(v or "").strip()
    if required and not s:
        raise Bad(f"{label} is required.")
    if len(s) > limit:
        raise Bad(f"{label} must be {limit} characters or less.")
    return s


def clean_username(v):
    s = str(v or "").strip()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.]{2,29}", s):
        raise Bad("Username: 3 to 30 letters or numbers, starting with a letter.")
    return s


def clean_password(v):
    s = str(v or "")
    if not 8 <= len(s) <= 128:
        raise Bad("Password must be at least 8 characters.")
    return s


def paise(v, allow_zero=False, allow_negative=False):
    s = str(v if v not in (None, "") else "0").replace(",", "").strip()
    if not re.fullmatch(r"-?\d{1,10}(\.\d{1,2})?", s):
        raise Bad("Enter a valid amount (up to 2 decimals).")
    n = round(float(s) * 100)
    if n < 0 and not allow_negative:
        raise Bad("Amount can't be negative.")
    if n == 0 and not allow_zero:
        raise Bad("Enter an amount above zero.")
    return n


def clean_day(v):
    try:
        d = date.fromisoformat(str(v))
    except ValueError:
        raise Bad("Pick a valid date.")
    if not 2000 <= d.year <= 2100:
        raise Bad("Pick a valid date.")
    return d.isoformat()


def create_app(config=None):
    load_env()
    app = Flask(__name__, static_folder=None)
    app.config.update(
        DB=os.environ.get("DB_PATH", os.path.join(BASE, "data", "wallet.db")),
        ALLOW_SIGNUP=flag("ALLOW_SIGNUP", "1"),
        COUNTRY_CODE=os.environ.get("COUNTRY_CODE", "91"),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=flag("COOKIE_SECURE", "0"),
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        MAX_CONTENT_LENGTH=64 * 1024,
        GEOCODE=None,
        # Vercel's database screen may add a STORAGE_ prefix to the names.
        DATABASE_URL=next((os.environ[k] for k in ("DATABASE_URL", "POSTGRES_URL", "STORAGE_DATABASE_URL",
                                                   "STORAGE_POSTGRES_URL") if os.environ.get(k)), ""),
    )
    on_vercel = bool(os.environ.get("VERCEL"))
    if on_vercel:  # always HTTPS behind Vercel's proxy
        app.config["SESSION_COOKIE_SECURE"] = True
    app.config.update(config or {})
    url = app.config["DATABASE_URL"]
    if on_vercel and not (url and os.environ.get("SECRET_KEY")):
        raise RuntimeError("Set DATABASE_URL and SECRET_KEY in Vercel > Settings > Environment Variables.")
    if not url:
        os.makedirs(os.path.dirname(app.config["DB"]) or ".", exist_ok=True)

    key = os.environ.get("SECRET_KEY")
    if not key and url:
        raise RuntimeError("Set SECRET_KEY when using DATABASE_URL.")
    if not key:  # generate once and keep it, so logins survive restarts
        path = os.path.join(os.path.dirname(app.config["DB"]) or ".", "secret.key")
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.write(fd, secrets.token_hex(32).encode())
            os.close(fd)
        except FileExistsError:
            pass
        for _ in range(50):
            with open(path) as f:
                key = f.read()
            if key:
                break
            time.sleep(0.05)
    app.secret_key = key
    if on_vercel or flag("TRUST_PROXY", "0"):
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)

    first = DB(app.config["DB"], url)
    first.setup()
    first.close()

    # ---------- helpers ----------
    # Opening a Postgres connection is slow, so each thread keeps one between requests.
    kept = threading.local()

    def connect():
        if not url:
            return DB(app.config["DB"])
        con = getattr(kept, "con", None)
        if con and not con.con.closed and time.time() - kept.used > 30:
            try:
                con.execute("SELECT 1")  # the database drops idle connections
            except Exception:
                con.close()
        if not con or con.con.closed:
            con = kept.con = DB(app.config["DB"], url)
        kept.used = time.time()
        return con

    def db():
        if "db" not in g:
            g.db = connect()
        return g.db

    @app.teardown_appcontext
    def close(_):
        con = g.pop("db", None)
        if con and not con.pg:
            con.close()

    def one(sql, *a):
        return db().execute(sql, a).fetchone()

    def rows(sql, *a):
        return [dict(r) for r in db().execute(sql, a).fetchall()]

    def run(sql, *a):
        cur = db().execute(sql, a)
        db().commit()
        return cur

    def body():
        d = request.get_json(silent=True)
        if not isinstance(d, dict):
            raise Bad("Send the request as JSON.")
        return d

    def recent(key, window):
        return one("SELECT COUNT(*) n FROM events WHERE key=? AND at>?", key, int(time.time()) - window)["n"]

    def mark(key):
        run("DELETE FROM events WHERE at<?", int(time.time()) - 86400)
        run("INSERT INTO events VALUES(?,?)", key, int(time.time()))

    def public(u):
        return {k: u[k] for k in ("id", "name", "username", "phone", "theme", "mode", "currency")} | {
            "is_admin": bool(u["is_admin"]), "budget": u["budget"] / 100}

    def start_session(u):
        session.clear()
        session.permanent = True
        session["uid"], session["ver"] = u["id"], u["ver"]
        return jsonify(public(u))

    def current():
        u = one("SELECT * FROM users WHERE id=?", session.get("uid"))
        if not u or not u["active"] or u["ver"] != session.get("ver"):
            return None
        return u

    def auth(admin=False):
        def wrap(fn):
            @wraps(fn)
            def inner(*a, **k):
                u = current()
                if not u:
                    session.clear()
                    raise Bad("Please log in.", 401)
                if admin and not u["is_admin"]:
                    raise Bad("Only the admin can do this.", 403)
                g.user = u
                return fn(*a, **k)
            return inner
        return wrap

    def create_user(name, username, phone, password, admin=False):
        if one("SELECT 1 FROM users WHERE phone=?", phone):
            raise Bad("This phone number already has an account.", 409)
        if one("SELECT 1 FROM users WHERE lower(username)=lower(?)", username):
            raise Bad("That username is taken.", 409)
        con = db()
        try:
            with con.transaction():
                uid = con.execute(
                    "INSERT INTO users(name,username,phone,pw,is_admin,created) VALUES(?,?,?,?,?,?) RETURNING id",
                    (name, username, phone, generate_password_hash(password), int(admin),
                     int(time.time()))).fetchone()["id"]
                for n in ("Cash", "Bank", "UPI"):
                    con.execute("INSERT INTO accounts(user_id,name) VALUES(?,?)", (uid, n))
                for c in DEFAULT_CATEGORIES:
                    con.execute("INSERT INTO categories(user_id,name,kind,icon) VALUES(?,?,?,?)", (uid, *c))
        except con.IntegrityError:
            raise Bad("This phone number or username already has an account.", 409)
        return one("SELECT * FROM users WHERE id=?", uid)

    app.create_user = create_user

    # First run: make the admin from ADMIN_* settings, so no command has to be run.
    setup_error = ""
    if os.environ.get("ADMIN_PASSWORD"):
        with app.app_context():
            if not one("SELECT 1 FROM users LIMIT 1"):
                try:
                    create_user(clean_text(os.environ.get("ADMIN_NAME") or "Admin", "Name"),
                                clean_username(os.environ.get("ADMIN_USERNAME") or "admin"),
                                norm_phone(os.environ.get("ADMIN_PHONE"), app.config["COUNTRY_CODE"]),
                                clean_password(os.environ.get("ADMIN_PASSWORD")), admin=True)
                except Bad as e:
                    setup_error = f"Admin not created. Check the ADMIN_ settings: {e.msg}"
                    app.logger.error(setup_error)

    # ---------- OTP ----------
    def otp_hash(phone, code):
        return hmac.new(app.secret_key.encode(), f"{phone}:{code}".encode(), hashlib.sha256).hexdigest()

    def check_otp(phone, code, purpose):
        r = one("SELECT * FROM otps WHERE phone=? AND purpose=?", phone, purpose)
        if not r or r["expires"] < time.time():
            raise Bad("OTP expired. Get a new one.")
        # count the try first, so parallel guesses can't skip the limit
        if not run("UPDATE otps SET tries=tries+1 WHERE phone=? AND purpose=? AND tries<5", phone, purpose).rowcount:
            raise Bad("Too many wrong tries. Get a new OTP.", 429)
        if not hmac.compare_digest(r["hash"], otp_hash(phone, str(code or "").strip())):
            raise Bad("Wrong OTP. Try again.")

    def save_otp(phone, purpose, code, expires):
        run("""INSERT INTO otps(phone,purpose,hash,expires) VALUES(?,?,?,?) ON CONFLICT(phone,purpose)
            DO UPDATE SET hash=excluded.hash, expires=excluded.expires, tries=0""",
            phone, purpose, otp_hash(phone, code), expires)

    # ---------- request guards ----------
    @app.before_request
    def csrf():
        # A custom header can't be set cross-site without CORS, which we never allow.
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("X-Wallet") != "1":
            raise Bad("Request blocked.", 403)

    @app.after_request
    def headers(r):
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["X-Frame-Options"] = "DENY"
        r.headers["Referrer-Policy"] = "same-origin"
        r.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "connect-src 'self' https://api.bigdatacloud.net; frame-ancestors 'none'")
        if request.path.startswith("/api/"):
            r.headers["Cache-Control"] = "no-store"
        return r

    @app.errorhandler(Bad)
    def bad(e):
        return jsonify(error=e.msg, **e.extra), e.code

    # ---------- pages ----------
    @app.get("/")
    def index():
        return send_from_directory(os.path.join(BASE, "static"), "index.html")

    @app.get("/sw.js")
    def sw():
        return send_from_directory(os.path.join(BASE, "static"), "sw.js", max_age=0)

    @app.get("/static/<path:name>")
    def static_files(name):
        # fonts, and files asked for with a version number, never change: let the browser keep them
        keep = name.endswith(".woff2") or bool(request.args.get("v"))
        r = send_from_directory(os.path.join(BASE, "static"), name, max_age=31536000 if keep else None)
        if keep:
            r.cache_control.immutable = True
        return r

    # ---------- auth ----------
    @app.get("/api/config")
    def get_config():
        return jsonify(signup=app.config["ALLOW_SIGNUP"])

    @app.post("/api/otp/send")
    def otp_send():
        """In-app OTP for new accounts. The code is shown on screen, so it does not prove who owns the number."""
        if not app.config["ALLOW_SIGNUP"]:
            raise Bad("Sign up is closed. Ask the admin for an account.", 403)
        phone = norm_phone(body().get("phone"), app.config["COUNTRY_CODE"])
        ip = f"otpip:{request.remote_addr}"
        if recent(ip, 3600) >= 30:
            raise Bad("Too many OTP requests. Try again in an hour.", 429)
        mark(ip)
        if one("SELECT 1 FROM users WHERE phone=?", phone):
            raise Bad("This number is already registered. Log in.", 409, exists=True)
        code = f"{secrets.randbelow(900000) + 100000}"
        save_otp(phone, "signup", code, int(time.time()) + 600)
        return jsonify(code=code, phone=phone, minutes=10)

    # ---------- place name ----------
    def geocode(lat, lon):
        if app.config["GEOCODE"]:
            return app.config["GEOCODE"](lat, lon)
        q = urllib.parse.urlencode({"format": "jsonv2", "lat": lat, "lon": lon, "zoom": 14, "accept-language": "en"})
        req = urllib.request.Request("https://nominatim.openstreetmap.org/reverse?" + q,
                                     headers={"User-Agent": f"PersonalWallet/1.0 (+{request.host_url})"})
        with urllib.request.urlopen(req, timeout=8) as r:
            a = json.load(r).get("address", {})
        area = next((a[k] for k in ("neighbourhood", "suburb", "quarter", "village", "hamlet") if a.get(k)), "")
        city = next((a[k] for k in ("city", "town", "municipality", "state_district", "county") if a.get(k)), "")
        return ", ".join(dict.fromkeys(x for x in (area, city) if x))

    @app.get("/api/place")
    @auth()
    def place():
        try:
            lat, lon = float(request.args["lat"]), float(request.args["lon"])
        except (KeyError, ValueError):
            raise Bad("Send lat and lon.")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise Bad("Send lat and lon.")
        lat, lon = round(lat, 3), round(lon, 3)  # about 100 m
        key = f"geo:{lat},{lon}"
        cached = one("SELECT value FROM settings WHERE name=?", key)
        if cached:
            return jsonify(name=cached["value"])
        mine = f"geo:{g.user['id']}"
        if recent("geo", 1) or recent(mine, 3600) >= 30:  # OpenStreetMap allows 1 request a second
            return jsonify(name="")
        mark("geo")
        mark(mine)
        try:
            name = str(geocode(lat, lon))[:60]
        except (OSError, ValueError, AttributeError):
            app.logger.warning("Place lookup failed")
            name = ""
        if name:
            run("INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", key, name)
        return jsonify(name=name)

    @app.post("/api/register")
    def register():
        if not app.config["ALLOW_SIGNUP"]:
            raise Bad("Sign up is closed. Ask the admin for an account.", 403)
        d = body()
        name = clean_text(d.get("name"), "Name")
        username = clean_username(d.get("username"))
        password = clean_password(d.get("password"))
        phone = norm_phone(d.get("phone"), app.config["COUNTRY_CODE"])
        ip = f"reg:{request.remote_addr}"
        if recent(ip, 3600) >= 10:
            raise Bad("Too many sign ups from this network. Try later.", 429)
        if one("SELECT 1 FROM users WHERE phone=?", phone):
            raise Bad("This number is already registered. Log in.", 409, exists=True)
        check_otp(phone, d.get("otp"), "signup")
        u = create_user(name, username, phone, password)
        run("DELETE FROM otps WHERE phone=?", phone)
        mark(ip)
        return start_session(u)

    @app.post("/api/login")
    def login():
        d = body()
        if setup_error and not one("SELECT 1 FROM users LIMIT 1"):
            raise Bad(setup_error, 503)
        ident = str(d.get("identifier") or "").strip()
        if re.match(r"[A-Za-z]", ident):
            u = one("SELECT * FROM users WHERE lower(username)=lower(?)", ident)
            key = f"login:{u['phone'] if u else ident.lower()}"
        else:
            phone = norm_phone(ident, app.config["COUNTRY_CODE"])
            u = one("SELECT * FROM users WHERE phone=?", phone)
            key = f"login:{phone}"
        ip = f"loginip:{request.remote_addr}"
        if recent(key, 900) >= 8 or recent(ip, 900) >= 40:
            raise Bad("Too many tries. Wait 15 minutes.", 429)
        if not u or not check_password_hash(u["pw"], str(d.get("password") or "")):
            mark(key)
            mark(ip)
            raise Bad("Wrong username, phone or password.", 401)
        if not u["active"]:
            raise Bad("This account is turned off. Contact the admin.", 403)
        run("DELETE FROM events WHERE key=?", key)
        return start_session(u)

    @app.post("/api/logout")
    def logout():
        session.clear()
        return jsonify(ok=True)

    # ---------- profile ----------
    @app.get("/api/me")
    @auth()
    def me():
        return jsonify(public(g.user))

    @app.patch("/api/me")
    @auth()
    def me_update():
        d, u = body(), dict(g.user)
        if "name" in d:
            u["name"] = clean_text(d["name"], "Name")
        if d.get("theme") in THEMES:
            u["theme"] = d["theme"]
        if d.get("mode") in MODES:
            u["mode"] = d["mode"]
        if "currency" in d:
            u["currency"] = clean_text(d["currency"], "Currency symbol", 4)
        if "budget" in d:
            u["budget"] = paise(d["budget"], allow_zero=True)
        run("UPDATE users SET name=?,theme=?,mode=?,currency=?,budget=? WHERE id=?",
            u["name"], u["theme"], u["mode"], u["currency"], u["budget"], u["id"])
        return jsonify(public(u))

    @app.post("/api/password")
    @auth()
    def change_password():
        d = body()
        key = f"pw:{g.user['id']}"
        if recent(key, 900) >= 8:
            raise Bad("Too many tries. Wait 15 minutes.", 429)
        if not check_password_hash(g.user["pw"], str(d.get("current") or "")):
            mark(key)
            raise Bad("Current password is wrong.")
        run("UPDATE users SET pw=?, ver=ver+1 WHERE id=?",
            generate_password_hash(clean_password(d.get("new"))), g.user["id"])
        session["ver"] = g.user["ver"] + 1  # this device stays in, others are logged out
        return jsonify(ok=True)

    # ---------- wallet ----------
    TX_SQL = """SELECT t.id,t.kind,t.amount/100.0 amount,t.account_id,t.to_account_id,t.category_id,
      t.note,t.day,c.name category,c.icon,a.name account,b.name to_account
      FROM tx t JOIN accounts a ON a.id=t.account_id
      LEFT JOIN accounts b ON b.id=t.to_account_id LEFT JOIN categories c ON c.id=t.category_id
      WHERE t.user_id=?"""
    ORDER = " ORDER BY t.day DESC, t.id DESC"

    @app.get("/api/summary")
    @auth()
    def summary():
        uid = g.user["id"]
        month = request.args.get("month", "")
        today = clean_day(request.args.get("today") or date.today().isoformat())
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
            month = today[:7]
        accounts = rows("""SELECT a.id,a.name,a.opening/100.0 opening,(a.opening
          + COALESCE((SELECT SUM(CASE WHEN kind='income' THEN amount ELSE -amount END) FROM tx WHERE account_id=a.id),0)
          + COALESCE((SELECT SUM(amount) FROM tx WHERE to_account_id=a.id),0))/100.0 balance
          FROM accounts a WHERE a.user_id=? ORDER BY a.id""", uid)
        cats = rows("SELECT id,name,kind,icon,budget/100.0 budget FROM categories WHERE user_id=? ORDER BY id", uid)
        span = (uid, month + "-01", month + "-31")
        total = {r["kind"]: r["s"] / 100 for r in rows(
            "SELECT kind,SUM(amount) s FROM tx WHERE user_id=? AND day BETWEEN ? AND ? GROUP BY kind", *span)}
        by_cat = rows("""SELECT t.kind, t.category_id id, COALESCE(c.name,'No category') name,
          COALESCE(c.icon,'•') icon, SUM(t.amount)/100.0 total FROM tx t LEFT JOIN categories c ON c.id=t.category_id
          WHERE t.user_id=? AND t.day BETWEEN ? AND ? AND t.kind!='transfer'
          GROUP BY t.kind,t.category_id,c.name,c.icon ORDER BY total DESC""", *span)
        daily = rows("""SELECT day, SUM(amount)/100.0 total FROM tx WHERE user_id=? AND day BETWEEN ? AND ?
          AND kind='expense' GROUP BY day""", *span)
        spent_today = one("SELECT COALESCE(SUM(amount),0) s FROM tx WHERE user_id=? AND day=? AND kind='expense'",
                          uid, today)["s"] / 100
        return jsonify(
            month=month, accounts=accounts, categories=cats,
            balance=round(sum(a["balance"] for a in accounts), 2),
            income=total.get("income", 0), expense=total.get("expense", 0), today=spent_today,
            by_category=by_cat, daily={r["day"]: r["total"] for r in daily},
            recent=rows(TX_SQL + ORDER + " LIMIT 6", uid))

    def filtered(args):
        sql, p = TX_SQL, [g.user["id"]]
        if args.get("kind") in ("expense", "income", "transfer"):
            sql += " AND t.kind=?"
            p.append(args["kind"])
        if args.get("from"):
            sql += " AND t.day>=?"
            p.append(clean_day(args["from"]))
        if args.get("to"):
            sql += " AND t.day<=?"
            p.append(clean_day(args["to"]))
        q = (args.get("q") or "").strip()[:60]
        if q:
            sql += " AND (lower(t.note) LIKE lower(?) ESCAPE '\\' OR lower(c.name) LIKE lower(?) ESCAPE '\\' OR lower(a.name) LIKE lower(?) ESCAPE '\\')"
            like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            p += [like] * 3
        return sql + ORDER, p

    @app.get("/api/tx")
    @auth()
    def tx_list():
        sql, p = filtered(request.args)
        offset = request.args.get("offset", 0, type=int)
        found = rows(sql + " LIMIT 51 OFFSET ?", *p, max(0, offset))
        return jsonify(items=found[:50], more=len(found) > 50)

    def owned(table, rid, label):
        r = one(f"SELECT * FROM {table} WHERE id=? AND user_id=?", rid, g.user["id"])
        if not r:
            raise Bad(f"{label} not found.", 404)
        return r

    def tx_values(d):
        kind = d.get("kind")
        if kind not in ("expense", "income", "transfer"):
            raise Bad("Choose spent, earned or transfer.")
        amount = paise(d.get("amount"))
        account = owned("accounts", d.get("account_id"), "Account")["id"]
        to = cat = None
        if kind == "transfer":
            to = owned("accounts", d.get("to_account_id"), "Account")["id"]
            if to == account:
                raise Bad("Choose two different accounts.")
        elif d.get("category_id"):
            c = owned("categories", d["category_id"], "Category")
            if c["kind"] != kind:
                raise Bad("That category doesn't match this entry.")
            cat = c["id"]
        return (kind, amount, account, to, cat,
                clean_text(d.get("note"), "Note", 200, False), clean_day(d.get("day")))

    @app.post("/api/tx")
    @auth()
    def tx_add():
        cur = db().execute("""INSERT INTO tx(kind,amount,account_id,to_account_id,category_id,note,day,user_id,created)
                  VALUES(?,?,?,?,?,?,?,?,?) RETURNING id""", (*tx_values(body()), g.user["id"], int(time.time())))
        rid = cur.fetchone()["id"]
        db().commit()
        return jsonify(id=rid), 201

    @app.put("/api/tx/<int:rid>")
    @auth()
    def tx_edit(rid):
        owned("tx", rid, "Entry")
        run("UPDATE tx SET kind=?,amount=?,account_id=?,to_account_id=?,category_id=?,note=?,day=? WHERE id=?",
            *tx_values(body()), rid)
        return jsonify(ok=True)

    @app.delete("/api/tx/<int:rid>")
    @auth()
    def tx_delete(rid):
        owned("tx", rid, "Entry")
        run("DELETE FROM tx WHERE id=?", rid)
        return jsonify(ok=True)

    @app.post("/api/accounts")
    @app.put("/api/accounts/<int:rid>")
    @auth()
    def account_save(rid=None):
        d = body()
        name = clean_text(d.get("name"), "Account name", 30)
        opening = paise(d.get("opening"), allow_zero=True, allow_negative=True)
        if rid:
            owned("accounts", rid, "Account")
            run("UPDATE accounts SET name=?,opening=? WHERE id=?", name, opening, rid)
        else:
            run("INSERT INTO accounts(user_id,name,opening) VALUES(?,?,?)", g.user["id"], name, opening)
        return jsonify(ok=True)

    @app.delete("/api/accounts/<int:rid>")
    @auth()
    def account_delete(rid):
        owned("accounts", rid, "Account")
        if one("SELECT 1 FROM tx WHERE account_id=? OR to_account_id=?", rid, rid):
            raise Bad("This account has entries. Rename it, or delete its entries first.", 409)
        if one("SELECT COUNT(*) n FROM accounts WHERE user_id=?", g.user["id"])["n"] <= 1:
            raise Bad("Keep at least one account.", 409)
        run("DELETE FROM accounts WHERE id=?", rid)
        return jsonify(ok=True)

    @app.post("/api/categories")
    @app.put("/api/categories/<int:rid>")
    @auth()
    def category_save(rid=None):
        d = body()
        name = clean_text(d.get("name"), "Category name", 30)
        icon = clean_text(d.get("icon"), "Icon", 20, False) or "box"
        budget = paise(d.get("budget"), allow_zero=True)
        if rid:
            owned("categories", rid, "Category")
            run("UPDATE categories SET name=?,icon=?,budget=? WHERE id=?", name, icon, budget, rid)
        else:
            if d.get("kind") not in ("expense", "income"):
                raise Bad("Choose spent or earned.")
            run("INSERT INTO categories(user_id,name,kind,icon,budget) VALUES(?,?,?,?,?)",
                g.user["id"], name, d["kind"], icon, budget)
        return jsonify(ok=True)

    @app.delete("/api/categories/<int:rid>")
    @auth()
    def category_delete(rid):
        owned("categories", rid, "Category")
        run("DELETE FROM categories WHERE id=?", rid)
        return jsonify(ok=True)

    @app.get("/api/export.csv")
    @auth()
    def export():
        sql, p = filtered(request.args)
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(["Date", "Type", "Amount", "Category", "Account", "To account", "Note"])
        # stop spreadsheet apps from running text as a formula
        safe = lambda s: "'" + s if s and s[0] in "=+-@\t\r" else (s or "")
        for r in rows(sql, *p):
            w.writerow([r["day"], {"expense": "Spent", "income": "Earned", "transfer": "Transfer"}[r["kind"]],
                        f"{r['amount']:.2f}", safe(r["category"]), safe(r["account"]),
                        safe(r["to_account"]), safe(r["note"])])
        return Response("\ufeff" + out.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": "attachment; filename=wallet.csv"})

    # ---------- admin: users (never exposes anyone's money data) ----------
    @app.get("/api/users")
    @auth(admin=True)
    def users():
        return jsonify(rows("SELECT id,name,username,phone,is_admin,active FROM users ORDER BY id"))

    @app.post("/api/users")
    @auth(admin=True)
    def users_add():
        d = body()
        create_user(clean_text(d.get("name"), "Name"), clean_username(d.get("username")),
                    norm_phone(d.get("phone"), app.config["COUNTRY_CODE"]), clean_password(d.get("password")))
        return jsonify(ok=True), 201

    def other_user(rid):
        u = one("SELECT * FROM users WHERE id=?", rid)
        if not u:
            raise Bad("User not found.", 404)
        if u["id"] == g.user["id"]:
            raise Bad("You can't change your own account here.")
        return u

    @app.patch("/api/users/<int:rid>")
    @auth(admin=True)
    def users_edit(rid):
        other_user(rid)
        d = body()
        if "active" in d:
            run("UPDATE users SET active=?, ver=ver+1 WHERE id=?", int(bool(d["active"])), rid)
        if d.get("password"):
            run("UPDATE users SET pw=?, ver=ver+1 WHERE id=?",
                generate_password_hash(clean_password(d["password"])), rid)
        return jsonify(ok=True)

    @app.delete("/api/users/<int:rid>")
    @auth(admin=True)
    def users_delete(rid):
        other_user(rid)
        run("DELETE FROM tx WHERE user_id=?", rid)
        run("DELETE FROM users WHERE id=?", rid)
        return jsonify(ok=True)

    return app

