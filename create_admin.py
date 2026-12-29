"""Create the first admin:  python create_admin.py"""
from getpass import getpass

from wallet import Bad, clean_password, clean_text, clean_username, create_app, norm_phone

app = create_app()
with app.app_context():
    try:
        u = app.create_user(
            clean_text(input("Name: "), "Name"),
            clean_username(input("Username: ")),
            norm_phone(input("Phone: "), app.config["COUNTRY_CODE"]),
            clean_password(getpass("Password (8+ characters): ")),
            admin=True)
        print(f"Admin '{u['username']}' created.")
    except Bad as e:
        raise SystemExit(e.msg)
