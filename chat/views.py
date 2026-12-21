"""Pages: index, login, register, logout, profile, chat (ports of the PHP page files)."""
import re

import bcrypt
from django.conf import settings
from django.core import signing
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.http import HttpResponseRedirect
from django.middleware.csrf import rotate_token
from django.shortcuts import redirect, render

from .db import execute, q_one, q_val
from .utils import (UploadError, avatar_url, current_user, current_user_id, handle_upload,
                    json_out, login_required_page)

USERNAME_RE = re.compile(r'^[A-Za-z0-9_]{3,30}$')
PHONE_RE = re.compile(r'^\+[1-9]\d{6,14}$')
LOGOUT_SALT = 'chatapp.logout'


# ------------------------------------------------------------------ passwords (bcrypt, compatible with PHP password_hash)
def hash_password(raw):
    return bcrypt.hashpw(raw.encode('utf-8')[:72], bcrypt.gensalt()).decode('ascii')


def check_password(raw, hashed):
    try:
        h = hashed.replace('$2y$', '$2b$', 1) if hashed.startswith('$2y$') else hashed
        return bcrypt.checkpw(raw.encode('utf-8')[:72], h.encode('ascii'))
    except (ValueError, TypeError):
        return False


def _log_in(request, user_id, username):
    request.session.flush()
    request.session['user_id'] = int(user_id)
    request.session['username'] = username
    rotate_token(request)


# ------------------------------------------------------------------ pages
def index(request):
    return redirect('chat' if current_user_id(request) else 'login')


def login_view(request):
    if current_user_id(request):
        return redirect('chat')
    error, ident = '', ''
    if request.method == 'POST':
        ident = request.POST.get('identity', '').strip()
        password = request.POST.get('password', '')
        if not ident or not password:
            error = 'Enter your username/email and password.'
        else:
            u = q_one('SELECT id,username,password FROM users WHERE username=%s OR email=%s LIMIT 1', [ident, ident])
            if u and check_password(password, u['password']):
                _log_in(request, u['id'], u['username'])
                execute('UPDATE users SET is_online=1,last_seen=NOW() WHERE id=%s', [u['id']])
                return redirect('chat')
            error = 'Invalid credentials.'
    return render(request, 'chat/login.html', {
        'page_title': 'Login', 'body_class': 'auth-page login-page', 'error': error, 'ident': ident,
    })


def register_view(request):
    if current_user_id(request):
        return redirect('chat')
    errors = []
    v = {'username': '', 'email': '', 'full_name': '', 'phone_number': ''}
    if request.method == 'POST':
        v['username'] = request.POST.get('username', '').strip()
        v['email'] = request.POST.get('email', '').strip()
        v['full_name'] = request.POST.get('full_name', '').strip()
        raw_phone = request.POST.get('phone_number', '').strip()
        phone_number = re.sub(r'[\s().-]', '', raw_phone)
        v['phone_number'] = raw_phone
        pass1 = request.POST.get('password', '')
        pass2 = request.POST.get('password2', '')

        if not USERNAME_RE.match(v['username']):
            errors.append('Username must be 3-30 characters (letters, numbers, underscore).')
        try:
            validate_email(v['email'])
            if len(v['email']) > 100:
                raise ValidationError('too long')
        except ValidationError:
            errors.append('Enter a valid email address.')
        if v['full_name'] == '' or len(v['full_name']) > 100:
            errors.append('Full name is required (max 100 characters).')
        if not PHONE_RE.fullmatch(phone_number):
            errors.append('Enter a valid international phone number, e.g. +919876543210.')
        else:
            v['phone_number'] = phone_number
        if len(pass1) < 6:
            errors.append('Password must be at least 6 characters.')
        if pass1 != pass2:
            errors.append('Passwords do not match.')

        if not errors:
            if q_val('SELECT COUNT(*) FROM users WHERE username=%s OR email=%s', [v['username'], v['email']]) > 0:
                errors.append('Username or email is already taken.')
            elif q_val('SELECT COUNT(*) FROM users WHERE phone_number=%s', [v['phone_number']]) > 0:
                errors.append('That phone number is already registered.')
        if not errors:
            _, new_id = execute('INSERT INTO users (username,email,password,full_name,phone_number,is_online,last_seen,created_at) '
                                'VALUES (%s,%s,%s,%s,%s,1,NOW(),NOW())',
                                [v['username'], v['email'], hash_password(pass1), v['full_name'], v['phone_number']])
            _log_in(request, new_id, v['username'])
            return redirect('chat')
    return render(request, 'chat/register.html', {'page_title': 'Register', 'body_class': 'auth-page', 'errors': errors, 'v': v})


def logout_view(request):
    uid = current_user_id(request)
    token = request.GET.get('t', '')
    if uid:
        if not q_val('SELECT id FROM users WHERE id=%s', [uid]):
            request.session.flush()
            return redirect('login')
        try:
            ok = signing.loads(token, salt=LOGOUT_SALT, max_age=60 * 60 * 24 * 30) == uid
        except signing.BadSignature:
            ok = False
        if ok:
            execute('UPDATE users SET is_online=0,last_seen=NOW() WHERE id=%s', [uid])
            request.session.flush()
            return redirect('login')
    return redirect('chat' if uid else 'login')


@login_required_page
def profile_view(request):
    me = current_user(request)
    if not me:
        return redirect('login')
    msg, errors = '', []
    if request.method == 'POST':
        name = request.POST.get('full_name', '').strip()
        about = request.POST.get('about', '').strip()
        new_pass = request.POST.get('new_password', '')
        if name == '' or len(name) > 100:
            errors.append('Full name is required (max 100 characters).')
        if len(about) > 255:
            errors.append('About must be 255 characters or fewer.')
        if new_pass != '' and len(new_pass) < 6:
            errors.append('New password must be at least 6 characters.')
        avatar = me['avatar']
        f = request.FILES.get('avatar')
        if not errors and f:
            try:
                avatar = handle_upload(f, 'avatar')['path']
            except UploadError as e:
                errors.append(str(e))
        if not errors:
            execute('UPDATE users SET full_name=%s,about=%s,avatar=%s WHERE id=%s', [name, about, avatar, me['id']])
            if new_pass != '':
                execute('UPDATE users SET password=%s WHERE id=%s', [hash_password(new_pass), me['id']])
            msg = 'Profile updated.'
            me = current_user(request)
    return render(request, 'chat/profile.html', {
        'page_title': 'Profile', 'body_class': 'auth-page profile-page', 'me': me, 'me_avatar': avatar_url(me['avatar']),
        'msg': msg, 'errors': errors,
    })


@login_required_page
def chat_view(request):
    me = current_user(request)
    if not me:
        return redirect('login')
    requested_tab = request.GET.get('tab')
    initial_tab = requested_tab if requested_tab in ('chats', 'groups', 'calls', 'status') else 'chats'
    execute('UPDATE users SET is_online=1,last_seen=NOW() WHERE id=%s', [me['id']])
    return render(request, 'chat/chat.html', {
        'page_title': 'Chats', 'body_class': 'chat-page', 'me': me, 'me_avatar': avatar_url(me['avatar']),
        'logout_token': signing.dumps(me['id'], salt=LOGOUT_SALT),
        'initial_tab': initial_tab,
    })


def csrf_failure(request, reason=''):
    """Custom CSRF failure: JSON for the API, bounce back to the form for pages."""
    if request.path.startswith('/api/'):
        return json_out({'ok': False, 'error': 'Invalid CSRF token'}, 403)
    return HttpResponseRedirect(request.path)
