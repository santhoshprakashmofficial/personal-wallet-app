import os, sys, pytest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import wallet
from wallet import DB, create_app
wallet.load_env = lambda *a: None

H = {"X-Wallet": "1"}

def make(tmp_path, **cfg):
    url = os.environ.get("TEST_PG", "")
    if url:  # fresh tables for every test
        import psycopg
        os.environ["SECRET_KEY"] = "test"
        with psycopg.connect(url, autocommit=True) as d:
            d.execute("DROP TABLE IF EXISTS tx, categories, accounts, users, otps, events, settings CASCADE")
    app = create_app({"DB": str(tmp_path / "t.db"), "DATABASE_URL": url, "ALLOW_SIGNUP": True,
                      "TESTING": True, **cfg})
    return app

def otp(c, phone): return c.post("/api/otp/send", headers=H, json={"phone": phone})

def reg(c, username="asha", phone="9876543210", **extra):
    if "otp" not in extra:
        extra["otp"] = otp(c, phone).json.get("code")
    return c.post("/api/register", headers=H, json={"name": "Asha", "username": username, "phone": phone, "password": "password123", **extra})

def summary(c): return c.get("/api/summary?month=2026-12&today=2026-12-28").json

def test_one_account_per_phone_in_any_format(tmp_path):
    app = make(tmp_path)
    assert reg(app.test_client()).status_code == 200
    for i, p in enumerate(["+91 98765 43210", "09876543210", "91-9876543210", "0091 9876543210", "+919876543210"]):
        r = reg(app.test_client(), f"user{i}", p)
        assert r.status_code == 409, (p, r.json)

def test_login_by_username_or_phone_and_lockout(tmp_path):
    app = make(tmp_path); reg(app.test_client())
    c = app.test_client()
    for ident in ("ASHA", "9876543210", "+91 98765-43210"):
        assert c.post("/api/login", headers=H, json={"identifier": ident, "password": "password123"}).status_code == 200
    for _ in range(8):
        assert c.post("/api/login", headers=H, json={"identifier": "asha", "password": "nope"}).status_code == 401
    assert c.post("/api/login", headers=H, json={"identifier": "9876543210", "password": "password123"}).status_code == 429

def test_wallet_maths_edit_delete_filter_export(tmp_path):
    app = make(tmp_path); c = app.test_client(); reg(c)
    s = summary(c); cash, bank = s["accounts"][0]["id"], s["accounts"][1]["id"]
    food = next(x["id"] for x in s["categories"] if x["name"] == "Food")
    def add(**k): return c.post("/api/tx", headers=H, json={"account_id": cash, "day": "2026-12-28", **k})
    assert add(kind="income", amount="1000", account_id=bank).status_code == 201
    assert add(kind="transfer", amount="300", account_id=bank, to_account_id=cash).status_code == 201
    tid = add(kind="expense", amount="0.10", category_id=food, note="=SUM(A1) tea").json["id"]
    add(kind="expense", amount="0.20", category_id=food)
    s = summary(c)
    assert (s["balance"], s["income"], s["expense"], s["today"]) == (999.7, 1000, 0.3, 0.3)
    assert [a["balance"] for a in s["accounts"][:2]] == [299.7, 700]
    assert c.put(f"/api/tx/{tid}", headers=H, json={"kind": "expense", "amount": "50", "account_id": cash, "day": "2026-12-27"}).status_code == 200
    assert summary(c)["expense"] == 50.2
    assert len(c.get("/api/tx?q=tea").json["items"]) == 0  # note was cleared by edit
    assert len(c.get("/api/tx?kind=expense&from=2026-12-28").json["items"]) == 1
    add(kind="expense", amount="1", note="=1+1")
    assert "'=1+1" in c.get("/api/export.csv").text
    assert c.delete(f"/api/tx/{tid}", headers=H).status_code == 200
    assert c.delete(f"/api/accounts/{cash}", headers=H).status_code == 409
    for bad in ("0", "-5", "abc", "1.234", ""):
        assert add(kind="expense", amount=bad).status_code == 400, bad
    assert add(kind="transfer", amount="1", to_account_id=cash).status_code == 400
    assert add(kind="expense", amount="1", day="2026-02-30").status_code == 400
    assert c.delete(f"/api/categories/{food}", headers=H).status_code == 200

def test_users_cannot_touch_each_other_and_admin(tmp_path):
    app = make(tmp_path)
    with app.app_context():
        app.create_user("Boss", "boss", "919000000001", "password123", admin=True)
    a, b, boss = app.test_client(), app.test_client(), app.test_client()
    reg(a); reg(b, "bala", "9000000002")
    acc = summary(a)["accounts"][0]["id"]
    tid = a.post("/api/tx", headers=H, json={"kind": "expense", "amount": 5, "account_id": acc, "day": "2026-12-28"}).json["id"]
    assert b.delete(f"/api/tx/{tid}", headers=H).status_code == 404
    assert b.post("/api/tx", headers=H, json={"kind": "expense", "amount": 5, "account_id": acc, "day": "2026-12-28"}).status_code == 404
    assert b.get("/api/tx").json["items"] == []
    assert b.get("/api/users").status_code == 403
    boss.post("/api/login", headers=H, json={"identifier": "boss", "password": "password123"})
    assert boss.post("/api/users", headers=H, json={"name": "C", "username": "chitra", "phone": "9000000003", "password": "password123"}).status_code == 201
    assert boss.post("/api/users", headers=H, json={"name": "D", "username": "dev", "phone": "+919000000003", "password": "password123"}).status_code == 409
    uid = a.get("/api/me").json["id"]
    boss.patch(f"/api/users/{uid}", headers=H, json={"active": False})
    assert a.get("/api/me").status_code == 401
    assert boss.delete(f"/api/users/{uid}", headers=H).status_code == 200

def test_otp_for_new_numbers_only(tmp_path):
    app = make(tmp_path); c = app.test_client(); p = "9876543210"
    assert reg(c, otp="").status_code == 400
    sent = otp(c, p).json
    code = sent["code"]
    for gone in ("/api/settings", "/api/otp/requests"):
        assert c.open(gone, method="PATCH" if "settings" in gone else "GET", headers=H, json={}).status_code == 404
    assert len(code) == 6 and sent["phone"] == "919876543210" and sent["minutes"] == 10
    wrong = "000000"
    assert reg(c, otp=wrong).status_code == 400
    assert reg(c, otp=code).status_code == 200
    r = otp(app.test_client(), "+91 " + p)  # registered: told to log in, no code
    assert r.status_code == 409 and r.json["exists"] and "code" not in r.json
    r = reg(app.test_client(), "other", p, otp=code)
    assert r.status_code == 409 and r.json["exists"]
    other = "9111111111"
    code = otp(c, other).json["code"]
    for _ in range(5): reg(c, "bala", other, otp=wrong)
    assert reg(c, "bala", other, otp=code).status_code == 429
    for gone in ("/api/reset", "/api/otp/continue"):
        assert c.post(gone, headers=H, json={}).status_code == 404

def test_place_name(tmp_path):
    calls = []
    app = make(tmp_path, GEOCODE=lambda a, b: calls.append((a, b)) or "Anna Nagar, Madurai")
    c = app.test_client()
    assert c.get("/api/place?lat=9.9&lon=78.1").status_code == 401
    reg(c)
    for _ in range(2):
        assert c.get("/api/place?lat=9.92001&lon=78.12").json == {"name": "Anna Nagar, Madurai"}
    assert calls == [(9.92, 78.12)]
    assert c.get("/api/place?lat=999&lon=0").status_code == 400

def test_csrf_and_password_change(tmp_path):
    app = make(tmp_path); c = app.test_client(); reg(c)
    assert c.post("/api/logout", json={}).status_code == 403
    assert c.post("/api/password", headers=H, json={"current": "bad", "new": "another123"}).status_code == 400
    assert c.post("/api/password", headers=H, json={"current": "password123", "new": "another123"}).status_code == 200
    assert c.get("/api/me").status_code == 200

def test_signup_closed(tmp_path):
    c = make(tmp_path, ALLOW_SIGNUP=False).test_client()
    assert otp(c, "9876543210").status_code == 403 and reg(c).status_code == 403

def test_admin_from_env(tmp_path, monkeypatch):
    for k, v in {"ADMIN_USERNAME": "admin", "ADMIN_PHONE": "YOUR_10_DIGIT_MOBILE", "ADMIN_PASSWORD": "password123"}.items():
        monkeypatch.setenv(k, v)
    login = {"identifier": "admin", "password": "password123"}
    bad = make(tmp_path).test_client().post("/api/login", headers=H, json=login)
    assert bad.status_code == 503 and "phone" in bad.json["error"]
    monkeypatch.setenv("ADMIN_PHONE", "9000000009")
    app = create_app({"DB": str(tmp_path / "t.db"), "DATABASE_URL": os.environ.get("TEST_PG", "")})
    r = app.test_client().post("/api/login", headers=H, json=login)
    assert r.status_code == 200 and r.json["is_admin"]
