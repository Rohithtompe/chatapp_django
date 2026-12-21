"""Shared helpers - port of includes/functions.php + includes/auth.php."""
import os
import secrets
from functools import wraps
from pathlib import Path

from django.conf import settings
from django.http import JsonResponse
from django.shortcuts import redirect
from django.templatetags.static import static

from .db import q_one, q_val


# ------------------------------------------------------------------ JSON / errors
class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.msg = msg
        self.code = code


def json_out(data, code=200):
    return JsonResponse(data, status=code, json_dumps_params={'ensure_ascii': False})


def to_int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


# ------------------------------------------------------------------ session / auth
def current_user_id(request):
    return to_int(request.session.get('user_id'), 0)


def current_user(request):
    uid = current_user_id(request)
    if not uid:
        return None
    user = q_one('SELECT id,username,email,full_name,avatar,about,phone_number FROM users WHERE id=%s', [uid])
    if user is None:
        request.session.flush()
    return user


def login_required_page(fn):
    @wraps(fn)
    def wrapper(request, *args, **kwargs):
        if not current_user_id(request):
            return redirect('login')
        return fn(request, *args, **kwargs)
    return wrapper


def api_view(post=False):
    """Every API endpoint: must be logged in (401), optionally POST only (405). CSRF is checked by Django's middleware."""
    def deco(fn):
        @wraps(fn)
        def wrapper(request, *args, **kwargs):
            uid = current_user_id(request)
            if not uid:
                return json_out({'ok': False, 'error': 'Not logged in'}, 401)
            if post and request.method != 'POST':
                return json_out({'ok': False, 'error': 'POST required'}, 405)
            try:
                return fn(request, uid, *args, **kwargs)
            except ApiError as e:
                return json_out({'ok': False, 'error': e.msg}, e.code)
        return wrapper
    return deco


def require_member(chat_id, uid):
    row = q_one('SELECT cm.*,c.type,c.name FROM chat_members cm JOIN chats c ON c.id=cm.chat_id '
                'WHERE cm.chat_id=%s AND cm.user_id=%s', [chat_id, uid])
    if not row:
        raise ApiError('You are not a member of this chat', 403)
    return row


# ------------------------------------------------------------------ urls
def media_url(path):
    return settings.MEDIA_URL + path if path else None


def avatar_url(path):
    return settings.MEDIA_URL + path if path else static('img/default-avatar.png')


# ------------------------------------------------------------------ uploads
class UploadError(Exception):
    pass


_IMG_SIGS = {
    'jpg': [b'\xff\xd8\xff'], 'jpeg': [b'\xff\xd8\xff'],
    'png': [b'\x89PNG\r\n\x1a\n'], 'gif': [b'GIF87a', b'GIF89a'],
}
_OLE = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
_ZIP = [b'PK\x03\x04', b'PK\x05\x06']
_DOC_SIGS = {
    'pdf': [b'%PDF'], 'doc': [_OLE], 'xls': [_OLE], 'ppt': [_OLE],
    'docx': _ZIP, 'xlsx': _ZIP, 'pptx': _ZIP, 'zip': _ZIP,
}
DOC_EXTS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'txt']


def _image_ok(ext, head):
    if ext == 'webp':
        return head[:4] == b'RIFF' and head[8:12] == b'WEBP'
    return any(head.startswith(s) for s in _IMG_SIGS.get(ext, []))


def _doc_ok(ext, head):
    if ext == 'txt':
        return b'\x00' not in head
    return any(head.startswith(s) for s in _DOC_SIGS.get(ext, []))


def handle_upload(f, mode='chat'):
    """Validate + store an uploaded file. mode: 'chat', 'avatar' or 'status'. Raises UploadError (user-safe message)."""
    orig = os.path.basename((f.name or '').replace('\0', ''))[:200]
    ext = orig.rsplit('.', 1)[-1].lower() if '.' in orig else ''
    size = f.size
    head = f.read(8192)
    f.seek(0)

    if ext in ('jpg', 'jpeg', 'png', 'gif', 'webp'):
        if not _image_ok(ext, head):
            raise UploadError('Invalid image file')
        if size > settings.MAX_IMAGE_BYTES:
            raise UploadError('Images must be 5 MB or smaller')
        kind = 'image'
    elif mode == 'chat' and ext in DOC_EXTS:
        if not _doc_ok(ext, head):
            raise UploadError('File content does not match its extension')
        if size > settings.MAX_DOC_BYTES:
            raise UploadError('Documents must be 20 MB or smaller')
        kind = 'document'
    else:
        if mode == 'avatar':
            raise UploadError('Avatar must be jpg, png, gif or webp')
        if mode == 'status':
            raise UploadError('Status photo must be jpg, png, gif or webp')
        raise UploadError('File type not allowed')

    sub = 'avatars' if mode == 'avatar' else ('images' if kind == 'image' else 'documents')
    folder = Path(settings.MEDIA_ROOT) / 'uploads' / sub
    try:
        folder.mkdir(parents=True, exist_ok=True)
        name = secrets.token_hex(16) + '.' + ext
        with open(folder / name, 'wb') as out:
            for chunk in f.chunks():
                out.write(chunk)
    except OSError:
        raise UploadError('Could not save file (check media/ permissions)')
    return {'path': 'uploads/%s/%s' % (sub, name), 'name': orig, 'size': size, 'type': kind}


def delete_upload_file(path):
    if not path or not path.startswith('uploads/'):
        return
    root = Path(settings.MEDIA_ROOT).resolve()
    full = (root / path).resolve()
    try:
        full.relative_to(root)
    except ValueError:
        return
    if full.is_file():
        try:
            full.unlink()
        except OSError:
            pass


# ------------------------------------------------------------------ messages
def msg_base_sql():
    """Base SELECT for messages visible to %(me)s in %(chat)s. Append conditions + ORDER/LIMIT. Params: chat, me (+ yours)."""
    return """SELECT m.id,m.chat_id,m.sender_id,m.message_type,m.message,m.file_path,m.file_name,m.file_size,m.reply_to_id,
        m.is_edited,m.deleted_for_all,UNIX_TIMESTAMP(m.created_at) ts,TIMESTAMPDIFF(SECOND,m.created_at,NOW()) age,
        u.full_name sender_name,u.avatar sender_avatar,
        r.message reply_message,r.message_type reply_type,r.deleted_for_all reply_deleted,ru.full_name reply_sender,
        (SELECT COUNT(*) FROM chat_members cm WHERE cm.chat_id=m.chat_id AND cm.user_id<>m.sender_id) others,
        (SELECT COUNT(*) FROM message_reads mr WHERE mr.message_id=m.id AND mr.user_id<>m.sender_id) reads_cnt,
        (SELECT COUNT(*) FROM chat_members cm2 JOIN users x ON x.id=cm2.user_id
            WHERE cm2.chat_id=m.chat_id AND cm2.user_id<>m.sender_id AND x.last_seen>NOW()-INTERVAL 60 SECOND) online_cnt
        FROM messages m
        JOIN users u ON u.id=m.sender_id
        LEFT JOIN messages r ON r.id=m.reply_to_id
        LEFT JOIN users ru ON ru.id=r.sender_id
        WHERE m.chat_id=%(chat)s
          AND m.created_at>=(SELECT joined_at FROM chat_members WHERE chat_id=%(chat)s AND user_id=%(me)s)
          AND NOT EXISTS(SELECT 1 FROM message_deletions d WHERE d.message_id=m.id AND d.user_id=%(me)s)"""


def format_message(r, me):
    deleted = bool(r['deleted_for_all'])
    mine = int(r['sender_id']) == me
    status = None
    if mine:
        others, reads_cnt, online_cnt = int(r['others']), int(r['reads_cnt']), int(r['online_cnt'])
        if others > 0 and reads_cnt >= others:
            status = 'read'
        elif online_cnt > 0 or reads_cnt > 0:
            status = 'delivered'
        else:
            status = 'sent'
    reply = None
    if r['reply_to_id']:
        rdel = bool(r['reply_deleted'])
        reply = {
            'id': int(r['reply_to_id']),
            'sender': r['reply_sender'] if r['reply_sender'] is not None else 'Unknown',
            'type': 'text' if rdel else r['reply_type'],
            'text': 'This message was deleted' if rdel else (r['reply_message'] or ''),
        }
    return {
        'id': int(r['id']), 'chat_id': int(r['chat_id']), 'sender_id': int(r['sender_id']),
        'sender_name': r['sender_name'], 'sender_avatar': avatar_url(r['sender_avatar']),
        'type': r['message_type'], 'text': None if deleted else r['message'],
        'file_url': None if deleted else media_url(r['file_path']),
        'file_name': None if deleted else r['file_name'],
        'file_size': None if deleted else (int(r['file_size']) if r['file_size'] is not None else None),
        'reply': None if deleted else reply, 'edited': bool(r['is_edited']), 'deleted': deleted,
        'ts': int(r['ts']), 'status': status,
        'can_edit': mine and not deleted and r['message_type'] == 'text' and int(r['age']) <= 900,
    }


# ------------------------------------------------------------------ status
def status_visible(status_id, uid):
    """Status row if uid may see it (own, or shares a chat with the poster, and not expired), else None."""
    return q_one("""SELECT s.* FROM statuses s
        WHERE s.id=%(id)s AND s.created_at>NOW()-INTERVAL 24 HOUR
          AND (s.user_id=%(me)s OR EXISTS(SELECT 1 FROM chat_members a JOIN chat_members b ON b.chat_id=a.chat_id
                WHERE a.user_id=%(me)s AND b.user_id=s.user_id))""", {'id': status_id, 'me': uid})
