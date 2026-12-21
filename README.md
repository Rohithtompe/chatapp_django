# MR Chat App - Django version (WhatsApp-style chat + 24h Status)

Same app as the PHP `chatapp-status` project, rebuilt on Django. **No React / no JS framework.**
Same UI (identical CSS + vanilla JS), features, data model, and JSON API.

## Quick start (SQLite)
1. In this folder:
   ```
   python -m venv venv
   venv\Scripts\activate          (macOS/Linux: source venv/bin/activate)
   pip install -r requirements.txt
   python manage.py migrate
   python manage.py runserver
   ```
2. Open http://127.0.0.1:8000/

SQLite is the default database. Django migrations create the chat tables and seed the demo accounts
(alice, bob, charlie; password `password123`). Sessions are file based. You can also create an account
from the registration page.

## Existing MySQL database (Windows + XAMPP)
Start **MySQL** in XAMPP, then import `sql/chatappstatus.sql` in phpMyAdmin for existing data. For a fresh
MySQL database, import `sql/database.sql` instead. Do not run `migrate` against an already-imported MySQL schema.
Demo logins (password `password123`): `alice`, `bob`, `charlie`. Passwords are bcrypt, so users created in the
PHP app can log in here and vice-versa.
Registration requires a unique international phone number (for example `+919876543210`). The Calls tab lists
people you share a chat with and opens the device's phone dialer; it does not place in-app voice calls.
For an existing imported MySQL database, add the field before using registration:
`ALTER TABLE users ADD phone_number VARCHAR(16) NOT NULL DEFAULT '';`

DB settings: edit `DATABASES` in `config/settings.py`; MySQL connection values can be set with `DB_NAME`, `DB_USER`,
`DB_PASS`, `DB_HOST`, and `DB_PORT`.
If you have old uploads from the PHP app, copy its `uploads/` folder contents into `media/uploads/`.

## Mapping from PHP
| PHP | Django |
|---|---|
| `login.php`, `register.php`, `profile.php`, `chat.php`, `logout.php` | `/login/`, `/register/`, `/profile/`, `/chat/`, `/logout/` (`chat/views.py`) |
| `api/*.php` | `/api/<same_name>/` (`chat/api.py`) |
| `includes/functions.php`, `includes/auth.php` | `chat/utils.py` |
| `assets/` | `static/` (CSS identical; JS only has URLs changed) |
| `uploads/` | `media/uploads/` |
| CSRF token (`X-CSRF-Token` header) | Django CSRF middleware, same header name |

Real-time is still long-polling (`/api/fetch_messages/`, 25 s). `runserver` is threaded so it works as-is.
For production use a threaded server (e.g. `waitress-serve --threads=64 config.wsgi:application`), set
`DJANGO_DEBUG=0`, a real `DJANGO_SECRET_KEY`, and serve `/static/` and `/media/` from the web server.
The chat list includes **MR AI**, powered by Groq. Set the API key in the server environment before starting
Django (PowerShell example):
```powershell
$env:GROQ_API_KEY = "your-groq-api-key"
python manage.py runserver
```
The key stays server-side and must not be added to JavaScript or committed to the project. The default model is
`openai/gpt-oss-120b`; optionally set `GROQ_MODEL` to another model enabled for your Groq account. AI conversation
history is saved in that browser's local storage.
In chat, swipe a message right to reply, or open its options to **Share** it to one or more chats, reply, or choose
**Select** to delete multiple messages.
Group admins can change a group's icon from its group info panel.
The attachment picker accepts up to 10 files per send; each is sent as its own message, with any caption/reply
attached to the first file.

## Notes
- `requirements.txt` requires Django 5.0 for database defaults and stays below 5.1 because XAMPP's MariaDB 10.4
  is not supported by Django 5.1+ (needs 10.5+). Use Python 3.10 - 3.12.
- Time handling follows PHP: naive server-local time and MySQL `NOW()`.
