"""JSON endpoints - 1:1 ports of the PHP files in api/. Same URLs (minus .php), same request fields, same JSON."""
import hashlib
import json
import re
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.conf import settings
from django.db import transaction

from .db import execute, q_all, q_one, q_val
from .utils import (ApiError, UploadError, api_view, avatar_url, delete_upload_file, format_message,
                    handle_upload, json_out, media_url, msg_base_sql, require_member, status_visible, to_int)


# ================================================================== calls
@api_view()
def get_call_contacts(request, uid):
    rows = q_all("""SELECT DISTINCT u.id,u.username,u.full_name,u.avatar,u.phone_number
        FROM chat_members mine
        JOIN chat_members peers ON peers.chat_id=mine.chat_id AND peers.user_id<>mine.user_id
        JOIN users u ON u.id=peers.user_id
        WHERE mine.user_id=%s AND u.id<>%s
        ORDER BY u.full_name""", [uid, uid])
    contacts = []
    for row in rows:
        phone = row['phone_number'] or ''
        if not re.fullmatch(r'\+[1-9]\d{6,14}', phone):
            phone = ''
        contacts.append({
            'id': int(row['id']),
            'username': row['username'],
            'full_name': row['full_name'],
            'avatar': avatar_url(row['avatar']),
            'phone_number': phone,
        })
    return json_out({'ok': True, 'contacts': contacts})


# ================================================================== chats
@api_view()
def get_chats(request, uid):
    rows = q_all("""SELECT c.id,c.type,c.name,c.avatar,UNIX_TIMESTAMP(c.created_at) cts,
        (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id=c.id) member_count,
        (SELECT MAX(m.id) FROM messages m WHERE m.chat_id=c.id AND m.created_at>=cm.joined_at
            AND NOT EXISTS(SELECT 1 FROM message_deletions d WHERE d.message_id=m.id AND d.user_id=%(me)s)) last_id,
        (SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id AND m.sender_id<>%(me)s AND m.deleted_for_all=0 AND m.created_at>=cm.joined_at
            AND NOT EXISTS(SELECT 1 FROM message_reads r WHERE r.message_id=m.id AND r.user_id=%(me)s)
            AND NOT EXISTS(SELECT 1 FROM message_deletions d WHERE d.message_id=m.id AND d.user_id=%(me)s)) unread
        FROM chat_members cm JOIN chats c ON c.id=cm.chat_id WHERE cm.user_id=%(me)s""", {'me': uid})

    chats = []
    for r in rows:
        c = {
            'id': int(r['id']), 'type': r['type'], 'name': r['name'], 'avatar': avatar_url(r['avatar']),
            'member_count': int(r['member_count']), 'unread': int(r['unread']),
            'peer_id': None, 'online': False, 'last_seen': None, 'about': None, 'username': None,
            'last': None, 'sort_ts': int(r['cts']),
        }
        if r['type'] == 'private':
            p = q_one("""SELECT u.id,u.full_name,u.avatar,u.about,u.username,UNIX_TIMESTAMP(u.last_seen) ls,(u.last_seen>NOW()-INTERVAL 60 SECOND) online
                FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=%s AND cm.user_id<>%s LIMIT 1""", [r['id'], uid])
            if p:
                c.update(name=p['full_name'], avatar=avatar_url(p['avatar']), peer_id=int(p['id']),
                         online=bool(p['online']), last_seen=int(p['ls']) if p['ls'] is not None else 0,
                         about=p['about'], username=p['username'])
            else:
                continue
        if r['last_id']:
            m = q_one("""SELECT m.id,m.sender_id,m.message_type,m.message,m.deleted_for_all,UNIX_TIMESTAMP(m.created_at) ts,u.full_name
                FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=%s""", [r['last_id']])
            if m:
                deleted = bool(m['deleted_for_all'])
                has_text = m['message'] is not None and m['message'] != ''
                if deleted:
                    text = 'This message was deleted'
                elif m['message_type'] == 'image':
                    text = m['message'] if has_text else 'Photo'
                elif m['message_type'] == 'document':
                    text = m['message'] if has_text else 'Document'
                else:
                    text = m['message'] or ''
                c['last'] = {'id': int(m['id']), 'type': 'text' if deleted else m['message_type'], 'text': text[:80],
                             'mine': int(m['sender_id']) == uid, 'sender': m['full_name'], 'ts': int(m['ts']), 'deleted': deleted}
                c['sort_ts'] = int(m['ts'])
        chats.append(c)
    chats.sort(key=lambda c: (c['sort_ts'], c['id']), reverse=True)
    return json_out({'ok': True, 'chats': chats})


@api_view()
def search_users(request, uid):
    q = request.GET.get('q', '').strip()
    if q == '':
        return json_out({'ok': True, 'users': []})
    like = '%' + q.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
    rows = q_all("""SELECT id,username,full_name,avatar,about,(last_seen>NOW()-INTERVAL 60 SECOND) online
        FROM users WHERE id<>%s AND (username LIKE %s OR full_name LIKE %s) ORDER BY full_name LIMIT 20""", [uid, like, like])
    users = [{'id': int(u['id']), 'username': u['username'], 'full_name': u['full_name'], 'avatar': avatar_url(u['avatar']),
              'about': u['about'], 'online': bool(u['online'])} for u in rows]
    return json_out({'ok': True, 'users': users})


@api_view(post=True)
def create_group(request, uid):
    """Creates a group chat, OR (type=private&user_id=X) finds/creates a private chat with user X."""
    ctype = request.POST.get('type', 'group')

    if ctype == 'private':
        other = to_int(request.POST.get('user_id'))
        if other <= 0 or other == uid:
            raise ApiError('Invalid user')
        if not q_val('SELECT id FROM users WHERE id=%s', [other]):
            raise ApiError('User not found', 404)
        existing = q_val("""SELECT c.id FROM chats c
            JOIN chat_members a ON a.chat_id=c.id AND a.user_id=%s
            JOIN chat_members b ON b.chat_id=c.id AND b.user_id=%s
            WHERE c.type='private' LIMIT 1""", [uid, other])
        if existing:
            return json_out({'ok': True, 'chat_id': int(existing), 'existing': True})
        try:
            with transaction.atomic():
                _, cid = execute("INSERT INTO chats (type,created_by,created_at) VALUES ('private',%s,NOW())", [uid])
                execute('INSERT INTO chat_members (chat_id,user_id,joined_at) VALUES (%s,%s,NOW())', [cid, uid])
                execute('INSERT INTO chat_members (chat_id,user_id,joined_at) VALUES (%s,%s,NOW())', [cid, other])
        except Exception:
            raise ApiError('Could not create chat', 500)
        return json_out({'ok': True, 'chat_id': int(cid), 'existing': False})

    name = request.POST.get('name', '').strip()
    if name == '' or len(name) > 100:
        raise ApiError('Group name is required (max 100 characters)')
    ids = list(dict.fromkeys(i for i in (to_int(x) for x in request.POST.getlist('member_ids[]')) if i > 0 and i != uid))
    if len(ids) < 1:
        raise ApiError('Select at least one other member')
    if len(ids) > 255:
        raise ApiError('Too many members')
    marks = ','.join(['%s'] * len(ids))
    valid = [int(r['id']) for r in q_all('SELECT id FROM users WHERE id IN (%s)' % marks, ids)]
    if len(valid) < 1:
        raise ApiError('Selected users not found')

    avatar = None
    f = request.FILES.get('avatar')
    if f:
        try:
            avatar = handle_upload(f, 'avatar')['path']
        except UploadError as e:
            raise ApiError(str(e))
    try:
        with transaction.atomic():
            _, cid = execute("INSERT INTO chats (type,name,avatar,created_by,created_at) VALUES ('group',%s,%s,%s,NOW())", [name, avatar, uid])
            execute('INSERT INTO chat_members (chat_id,user_id,is_admin,joined_at) VALUES (%s,%s,1,NOW())', [cid, uid])
            for v in valid:
                execute('INSERT INTO chat_members (chat_id,user_id,is_admin,joined_at) VALUES (%s,%s,0,NOW())', [cid, v])
    except Exception:
        raise ApiError('Could not create group', 500)
    return json_out({'ok': True, 'chat_id': int(cid)})


@api_view()
def get_group_members(request, uid):
    chat_id = to_int(request.GET.get('chat_id'))
    mem = require_member(chat_id, uid)
    rows = q_all("""SELECT u.id,u.username,u.full_name,u.avatar,u.about,cm.is_admin,UNIX_TIMESTAMP(u.last_seen) ls,(u.last_seen>NOW()-INTERVAL 60 SECOND) online
        FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=%s ORDER BY cm.is_admin DESC, u.full_name""", [chat_id])
    members = [{'id': int(u['id']), 'username': u['username'], 'full_name': u['full_name'], 'avatar': avatar_url(u['avatar']),
                'about': u['about'], 'is_admin': bool(u['is_admin']), 'online': bool(u['online']),
                'last_seen': int(u['ls']) if u['ls'] is not None else 0} for u in rows]
    return json_out({'ok': True, 'type': mem['type'], 'name': mem['name'], 'me_admin': bool(mem['is_admin']), 'members': members})


@api_view(post=True)
def update_group_avatar(request, uid):
    chat_id = to_int(request.POST.get('chat_id'))
    member = require_member(chat_id, uid)
    if member['type'] != 'group':
        raise ApiError('Not a group chat')
    if not member['is_admin']:
        raise ApiError('Only group admins can change the group icon', 403)
    image = request.FILES.get('avatar')
    if not image:
        raise ApiError('Choose an image for the group icon')
    try:
        uploaded = handle_upload(image, 'avatar')
    except UploadError as error:
        raise ApiError(str(error))
    execute('UPDATE chats SET avatar=%s WHERE id=%s AND type=%s',
            [uploaded['path'], chat_id, 'group'])
    return json_out({'ok': True, 'avatar': media_url(uploaded['path'])})


@api_view(post=True)
def add_group_member(request, uid):
    """Adds a user to a group (admin only). With make_admin=1 promotes an existing member instead."""
    chat_id = to_int(request.POST.get('chat_id'))
    target = to_int(request.POST.get('user_id'))
    mem = require_member(chat_id, uid)
    if mem['type'] != 'group':
        raise ApiError('Not a group chat')
    if not mem['is_admin']:
        raise ApiError('Only group admins can do this', 403)
    if not q_val('SELECT id FROM users WHERE id=%s', [target]):
        raise ApiError('User not found', 404)
    if request.POST.get('make_admin') not in (None, '', '0'):
        execute('UPDATE chat_members SET is_admin=1 WHERE chat_id=%s AND user_id=%s', [chat_id, target])
    else:
        execute('INSERT IGNORE INTO chat_members (chat_id,user_id,is_admin,joined_at) VALUES (%s,%s,0,NOW())', [chat_id, target])
    return json_out({'ok': True})


@api_view(post=True)
def remove_group_member(request, uid):
    """Admin removes a member, or any member removes themselves (leave group)."""
    chat_id = to_int(request.POST.get('chat_id'))
    target = to_int(request.POST.get('user_id')) or uid
    mem = require_member(chat_id, uid)
    if mem['type'] != 'group':
        raise ApiError('Not a group chat')
    if target != uid and not mem['is_admin']:
        raise ApiError('Only group admins can remove members', 403)
    execute('DELETE FROM chat_members WHERE chat_id=%s AND user_id=%s', [chat_id, target])
    execute('DELETE FROM typing_status WHERE chat_id=%s AND user_id=%s', [chat_id, target])
    # keep the group alive: ensure an admin remains; delete empty groups
    left = q_val('SELECT COUNT(*) FROM chat_members WHERE chat_id=%s', [chat_id])
    if left == 0:
        execute('DELETE FROM chats WHERE id=%s', [chat_id])
    else:
        admins = q_val('SELECT COUNT(*) FROM chat_members WHERE is_admin=1 AND chat_id=%s', [chat_id])
        if admins == 0:
            execute('UPDATE chat_members SET is_admin=1 WHERE id=(SELECT id FROM chat_members '
                    'WHERE chat_id=%s ORDER BY joined_at,id LIMIT 1)', [chat_id])
    return json_out({'ok': True, 'left_group': target == uid})


# ================================================================== messages
def _page_query(chat_id, uid, before_id):
    sql = msg_base_sql()
    params = {'chat': chat_id, 'me': uid}
    if before_id > 0:
        sql += ' AND m.id<%(before)s'
        params['before'] = before_id
    sql += ' ORDER BY m.id DESC LIMIT 31'
    rows = q_all(sql, params)
    more = len(rows) > 30
    rows = list(reversed(rows[:30]))
    return [format_message(r, uid) for r in rows], more


def _state(chat_id, uid, check, is_private):
    updates = []
    if check:
        ids = ','.join(str(int(i)) for i in check)
        for r in q_all(msg_base_sql() + ' AND m.id IN (' + ids + ')', {'chat': chat_id, 'me': uid}):
            m = format_message(r, uid)
            updates.append({'id': m['id'], 'text': m['text'], 'edited': m['edited'], 'deleted': m['deleted'],
                            'status': m['status'], 'can_edit': m['can_edit']})
    typing = [r['full_name'] for r in q_all("""SELECT u.full_name FROM typing_status t JOIN users u ON u.id=t.user_id
        WHERE t.chat_id=%s AND t.user_id<>%s AND t.updated_at>NOW()-INTERVAL 3 SECOND ORDER BY u.full_name""", [chat_id, uid])]
    others = q_all("""SELECT UNIX_TIMESTAMP(u.last_seen) ls,(u.last_seen>NOW()-INTERVAL 60 SECOND) online
        FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=%s AND cm.user_id<>%s""", [chat_id, uid])
    peer = None
    if is_private and others:
        peer = {'online': bool(others[0]['online']), 'last_seen': int(others[0]['ls']) if others[0]['ls'] is not None else 0}
    online_count = sum(1 for o in others if o['online'])
    return {'updates': updates, 'typing': typing, 'peer': peer, 'online_count': online_count}


def _signature(s):
    src = [s['updates'], s['typing'], s['peer'], s['online_count']]
    return hashlib.md5(json.dumps(src, sort_keys=True, default=str).encode('utf-8')).hexdigest()


def _finish(payload):
    payload['sig'] = _signature(payload)
    payload['ok'] = True
    return json_out(payload)


@api_view()
def fetch_messages(request, uid):
    """Long-poll endpoint.
       init=1       -> latest 30 messages, returns immediately
       before_id=N  -> 30 messages older than N (pagination), returns immediately
       otherwise    -> waits (up to 25s) for new messages OR a change in ticks/edits/deletes/typing/presence"""
    g = request.GET
    chat_id = to_int(g.get('chat_id'))
    member = require_member(chat_id, uid)
    last = max(0, to_int(g.get('last_message_id')))
    before = to_int(g.get('before_id'))
    init = g.get('init') not in (None, '', '0')
    client_sig = g.get('sig', '')
    check = list(dict.fromkeys(i for i in (to_int(x) for x in g.get('check', '').split(',')) if i > 0))[:60]
    timeout = min(25, max(1, to_int(g.get('polling_timeout'), 25)))
    is_private = member['type'] == 'private'

    if init or before > 0:
        msgs, more = _page_query(chat_id, uid, before)
        s = _state(chat_id, uid, [] if before > 0 else check, is_private)
        return _finish({'messages': msgs, 'has_more': more, **s})

    deadline = time.time() + timeout
    while True:
        rows = q_all(msg_base_sql() + ' AND m.id>%(last)s ORDER BY m.id ASC LIMIT 100', {'chat': chat_id, 'me': uid, 'last': last})
        s = _state(chat_id, uid, check, is_private)
        changed = client_sig != '' and _signature(s) != client_sig
        if rows or changed or time.time() >= deadline:
            return _finish({'messages': [format_message(r, uid) for r in rows], 'has_more': False, **s})
        time.sleep(1.5)  # 1.5s between DB checks


@api_view(post=True)
def send_message(request, uid):
    chat_id = to_int(request.POST.get('chat_id'))
    require_member(chat_id, uid)

    # rate limit: max 30 messages / minute / user
    if q_val('SELECT COUNT(*) FROM messages WHERE sender_id=%s AND created_at>NOW()-INTERVAL 60 SECOND', [uid]) >= 30:
        raise ApiError('Slow down - max 30 messages per minute', 429)

    text = request.POST.get('message', '').strip()
    if len(text) > 5000:
        raise ApiError('Message is too long (max 5000 characters)')

    mtype, fp, fn, fs = 'text', None, None, None
    token = request.POST.get('upload_token', '')
    if token != '':
        pending = dict(request.session.get('pending_uploads') or {})
        pend = pending.get(token)
        if not pend or not (Path(settings.MEDIA_ROOT) / token).is_file():
            raise ApiError('Upload expired, please attach the file again')
        mtype, fp, fn, fs = pend['type'], token, pend['name'], pend['size']
        del pending[token]
        request.session['pending_uploads'] = pending
    elif text == '':
        raise ApiError('Message is empty')

    reply_to = to_int(request.POST.get('reply_to_id'))
    if reply_to > 0 and not q_val('SELECT id FROM messages WHERE id=%s AND chat_id=%s', [reply_to, chat_id]):
        reply_to = 0
    _, new_id = execute('INSERT INTO messages (chat_id,sender_id,message_type,message,file_path,file_name,file_size,reply_to_id,created_at) '
                        'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,NOW())',
                        [chat_id, uid, mtype, text or None, fp, fn, fs, reply_to or None])
    # sending clears my typing flag
    execute('DELETE FROM typing_status WHERE chat_id=%s AND user_id=%s', [chat_id, uid])
    row = q_one(msg_base_sql() + ' AND m.id=%(id)s', {'chat': chat_id, 'me': uid, 'id': new_id})
    return json_out({'ok': True, 'message': format_message(row, uid) if row else None, 'id': int(new_id)})


@api_view(post=True)
def ai_chat(request, uid):
    api_key = settings.GROQ_API_KEY
    if not api_key:
        raise ApiError('AI chat is not configured. Set GROQ_API_KEY on the server.', 503)

    prompt = request.POST.get('message', '').strip()
    if not prompt:
        raise ApiError('Enter a message')
    if len(prompt) > 4000:
        raise ApiError('Message is too long (max 4000 characters)')

    try:
        history = json.loads(request.POST.get('history', '[]'))
    except json.JSONDecodeError:
        raise ApiError('Conversation history is invalid')
    if not isinstance(history, list) or len(history) > 12:
        raise ApiError('Conversation history is invalid')

    messages = [{
        'role': 'system',
        'content': 'You are MR AI, a helpful assistant inside MR Chat App. Be clear, friendly, and concise. '
                   'Do not claim to be a human or to have performed actions outside this chat.',
    }]
    for item in history:
        if (not isinstance(item, dict) or item.get('role') not in ('user', 'assistant')
                or not isinstance(item.get('content'), str) or len(item['content']) > 4000):
            raise ApiError('Conversation history is invalid')
        messages.append({'role': item['role'], 'content': item['content']})
    messages.append({'role': 'user', 'content': prompt})
    if sum(len(item['content']) for item in messages) > 24000:
        raise ApiError('Conversation is too long; start a new conversation')

    payload = json.dumps({
        'model': settings.GROQ_MODEL,
        'messages': messages,
        'max_completion_tokens': 1024,
        'temperature': 0.7,
    }).encode('utf-8')
    provider_request = Request(
        'https://api.groq.com/openai/v1/chat/completions',
        data=payload,
        headers={
            'Authorization': 'Bearer ' + api_key,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'User-Agent': 'MRChatApp/1.0',
        },
        method='POST',
    )
    try:
        with urlopen(provider_request, timeout=35) as response:
            result = json.loads(response.read().decode('utf-8'))
    except HTTPError as error:
        if error.code == 401:
            raise ApiError('Groq rejected the API key. Check GROQ_API_KEY on the server.', 502)
        if error.code == 429:
            raise ApiError('Groq is rate-limiting requests. Please try again shortly.', 429)
        if error.code >= 500:
            raise ApiError('Groq is temporarily unavailable. Please try again shortly.', 502)
        raw_error = error.read(8192)
        try:
            provider_error = json.loads(raw_error.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            provider_error = None
        detail = ''
        if isinstance(provider_error, dict):
            provider_detail = provider_error.get('error')
            if isinstance(provider_detail, dict):
                detail = provider_detail.get('message', '')
            elif isinstance(provider_detail, str):
                detail = provider_detail
            if not detail:
                detail = provider_error.get('message', '')
        if not detail:
            detail = raw_error.decode('utf-8', errors='replace').strip()
        if isinstance(detail, str) and detail:
            detail = detail.replace(api_key, '[redacted]').strip()[:240]
            raise ApiError('Groq returned HTTP {}: {}'.format(error.code, detail), 502)
        raise ApiError(
            'Groq returned HTTP {} ({}), without error details. Check the API key and model access in Groq Console.'
            .format(error.code, error.reason),
            502,
        )
    except URLError:
        raise ApiError('Could not connect to Groq. Check the server internet connection and try again.', 502)
    except TimeoutError:
        raise ApiError('Groq took too long to respond. Please try again.', 504)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ApiError('Groq returned an invalid response. Please try again.', 502)

    try:
        answer = result['choices'][0]['message']['content']
    except (KeyError, IndexError, TypeError):
        raise ApiError('Groq returned an empty response. Please try again.', 502)
    if not isinstance(answer, str) or not answer.strip():
        raise ApiError('Groq returned an empty response. Please try again.', 502)
    return json_out({'ok': True, 'reply': answer.strip()})


@api_view(post=True)
def share_message(request, uid):
    message_id = to_int(request.POST.get('message_id'))
    raw_chat_ids = request.POST.getlist('chat_ids[]') or request.POST.getlist('chat_ids')
    if not message_id or not raw_chat_ids or len(raw_chat_ids) > 10:
        raise ApiError('Choose a message and between 1 and 10 chats')
    chat_ids = [to_int(value, 0) for value in raw_chat_ids]
    if any(chat_id <= 0 for chat_id in chat_ids) or len(set(chat_ids)) != len(chat_ids):
        raise ApiError('Invalid chat selection')

    with transaction.atomic():
        source = q_one("""SELECT m.id,m.chat_id,m.message_type,m.message,m.file_path,m.file_name,m.file_size,
                u.full_name sender_name
            FROM messages m JOIN users u ON u.id=m.sender_id
            WHERE m.id=%s AND m.deleted_for_all=0
              AND NOT EXISTS(SELECT 1 FROM message_deletions d WHERE d.message_id=m.id AND d.user_id=%s)""",
            [message_id, uid])
        if not source:
            raise ApiError('Message not found', 404)
        require_member(int(source['chat_id']), uid)
        if source['message_type'] not in ('text', 'image', 'document'):
            raise ApiError('This message cannot be shared')
        if source['message_type'] != 'text':
            if not source['file_path']:
                raise ApiError('Attachment is unavailable', 404)
            media_root = Path(settings.MEDIA_ROOT).resolve()
            attachment = (media_root / source['file_path']).resolve()
            try:
                attachment.relative_to(media_root)
            except ValueError:
                raise ApiError('Attachment is unavailable', 404)
            if not attachment.is_file():
                raise ApiError('Attachment is unavailable', 404)

        for chat_id in chat_ids:
            if chat_id == int(source['chat_id']):
                raise ApiError('Choose a different chat')
            require_member(chat_id, uid)

        recent_count = q_val(
            'SELECT COUNT(*) FROM messages WHERE sender_id=%s AND created_at>NOW()-INTERVAL 60 SECOND',
            [uid],
        )
        if recent_count + len(chat_ids) > 30:
            raise ApiError('Slow down - max 30 messages per minute', 429)

        forwarded_text = 'Forwarded from {}:\n{}'.format(
            source['sender_name'],
            source['message'] or ('Photo' if source['message_type'] == 'image' else 'Document')
        )
        shared_ids = []
        for chat_id in chat_ids:
            _, new_id = execute(
                'INSERT INTO messages (chat_id,sender_id,message_type,message,file_path,file_name,file_size,created_at) '
                'VALUES (%s,%s,%s,%s,%s,%s,%s,NOW())',
                [chat_id, uid, source['message_type'], forwarded_text,
                 source['file_path'], source['file_name'], source['file_size']],
            )
            shared_ids.append(int(new_id))
    return json_out({'ok': True, 'count': len(shared_ids), 'message_ids': shared_ids})


@api_view(post=True)
def upload_file(request, uid):
    chat_id = to_int(request.POST.get('chat_id'))
    require_member(chat_id, uid)
    f = request.FILES.get('file')
    if not f:
        raise ApiError('No file received (is it larger than the upload limit?)')
    try:
        up = handle_upload(f, 'chat')
    except UploadError as e:
        raise ApiError(str(e))
    # remember the upload in the session so send_message can only attach files this user uploaded
    pending = list((request.session.get('pending_uploads') or {}).items())[-19:]
    pending = dict(pending)
    pending[up['path']] = {'name': up['name'], 'size': up['size'], 'type': up['type']}
    request.session['pending_uploads'] = pending
    return json_out({'ok': True, 'token': up['path'], 'type': up['type'], 'file_name': up['name'], 'file_size': up['size']})


@api_view(post=True)
def edit_message(request, uid):
    msg_id = to_int(request.POST.get('message_id'))
    text = request.POST.get('message', '').strip()
    if text == '':
        raise ApiError('Message cannot be empty')
    if len(text) > 5000:
        raise ApiError('Message is too long')
    m = q_one('SELECT chat_id,sender_id,message_type,deleted_for_all,TIMESTAMPDIFF(SECOND,created_at,NOW()) age FROM messages WHERE id=%s', [msg_id])
    if not m:
        raise ApiError('Message not found', 404)
    require_member(int(m['chat_id']), uid)
    if int(m['sender_id']) != uid:
        raise ApiError('You can only edit your own messages', 403)
    if m['message_type'] != 'text' or m['deleted_for_all']:
        raise ApiError('This message cannot be edited')
    if int(m['age']) > 900:
        raise ApiError('Messages can only be edited within 15 minutes')
    execute('UPDATE messages SET message=%s,is_edited=1 WHERE id=%s', [text, msg_id])
    return json_out({'ok': True})


@api_view(post=True)
def delete_message(request, uid):
    msg_id = to_int(request.POST.get('message_id'))
    mode = request.POST.get('mode', 'me')
    m = q_one('SELECT id,chat_id,sender_id FROM messages WHERE id=%s', [msg_id])
    if not m:
        raise ApiError('Message not found', 404)
    require_member(int(m['chat_id']), uid)
    if mode == 'all':
        if int(m['sender_id']) != uid:
            raise ApiError('Only the sender can delete for everyone', 403)
        execute('UPDATE messages SET deleted_for_all=1 WHERE id=%s', [msg_id])
    else:
        execute('INSERT IGNORE INTO message_deletions (message_id,user_id) VALUES (%s,%s)', [msg_id, uid])
    return json_out({'ok': True, 'mode': 'all' if mode == 'all' else 'me'})


@api_view(post=True)
def delete_messages(request, uid):
    raw_ids = request.POST.getlist('message_ids[]') or request.POST.getlist('message_ids')
    if not raw_ids or len(raw_ids) > 200:
        raise ApiError('Select between 1 and 200 messages')
    ids = [to_int(value, 0) for value in raw_ids]
    if any(message_id <= 0 for message_id in ids) or len(set(ids)) != len(ids):
        raise ApiError('Invalid message selection')

    mode = request.POST.get('mode', 'me')
    if mode not in ('me', 'all'):
        raise ApiError('Invalid delete mode')

    placeholders = ','.join(['%s'] * len(ids))
    with transaction.atomic():
        rows = q_all(
            'SELECT id,chat_id,sender_id FROM messages WHERE id IN (' + placeholders + ')',
            ids,
        )
        if len(rows) != len(ids):
            raise ApiError('One or more messages were not found', 404)
        for chat_id in {int(row['chat_id']) for row in rows}:
            require_member(chat_id, uid)
        if mode == 'all' and any(int(row['sender_id']) != uid for row in rows):
            raise ApiError('You can only delete your own messages for everyone', 403)

        for row in rows:
            if mode == 'all':
                execute('UPDATE messages SET deleted_for_all=1 WHERE id=%s', [row['id']])
            else:
                execute(
                    'INSERT IGNORE INTO message_deletions (message_id,user_id) VALUES (%s,%s)',
                    [row['id'], uid],
                )
    return json_out({'ok': True, 'mode': mode, 'ids': ids})


@api_view(post=True)
def mark_read(request, uid):
    chat_id = to_int(request.POST.get('chat_id'))
    require_member(chat_id, uid)
    marked, _ = execute("""INSERT IGNORE INTO message_reads (message_id,user_id,read_at)
        SELECT m.id,%s,NOW() FROM messages m
        WHERE m.chat_id=%s AND m.sender_id<>%s
          AND m.created_at>=(SELECT joined_at FROM chat_members WHERE chat_id=%s AND user_id=%s)
          AND NOT EXISTS(SELECT 1 FROM message_reads r WHERE r.message_id=m.id AND r.user_id=%s)""",
                        [uid, chat_id, uid, chat_id, uid, uid])
    return json_out({'ok': True, 'marked': int(marked)})


@api_view(post=True)
def typing(request, uid):
    chat_id = to_int(request.POST.get('chat_id'))
    require_member(chat_id, uid)
    execute('INSERT INTO typing_status (chat_id,user_id,updated_at) VALUES (%s,%s,NOW()) '
            'ON DUPLICATE KEY UPDATE updated_at=NOW()', [chat_id, uid])
    return json_out({'ok': True})


@api_view(post=True)
def presence(request, uid):
    execute('UPDATE users SET is_online=1,last_seen=NOW() WHERE id=%s', [uid])
    return json_out({'ok': True})


# ================================================================== status (24-hour stories)
@api_view()
def get_statuses(request, uid):
    """Active statuses: mine + those of people I share a chat with. Grouped per user."""
    rows = q_all("""SELECT s.id,s.user_id,s.type,s.content,s.bg_color,s.file_path,s.caption,UNIX_TIMESTAMP(s.created_at) ts,
        u.full_name,u.avatar,
        EXISTS(SELECT 1 FROM status_views v WHERE v.status_id=s.id AND v.user_id=%(me)s) seen,
        (SELECT COUNT(*) FROM status_views v2 WHERE v2.status_id=s.id) views
      FROM statuses s JOIN users u ON u.id=s.user_id
      WHERE s.created_at>NOW()-INTERVAL 24 HOUR
        AND (s.user_id=%(me)s OR EXISTS(SELECT 1 FROM chat_members a JOIN chat_members b ON b.chat_id=a.chat_id
              WHERE a.user_id=%(me)s AND b.user_id=s.user_id))
      ORDER BY s.user_id, s.id""", {'me': uid})

    groups = {}
    for r in rows:
        owner = int(r['user_id'])
        item = {
            'id': int(r['id']), 'type': r['type'], 'content': r['content'], 'bg': r['bg_color'],
            'file_url': media_url(r['file_path']), 'caption': r['caption'], 'ts': int(r['ts']),
            'seen': True if owner == uid else bool(r['seen']), 'views': int(r['views']),
        }
        g = groups.setdefault(owner, {'user_id': owner, 'name': r['full_name'], 'avatar': avatar_url(r['avatar']),
                                      'items': [], 'unseen': 0, 'latest_ts': 0})
        g['items'].append(item)
        if not item['seen']:
            g['unseen'] += 1
        g['latest_ts'] = max(g['latest_ts'], item['ts'])

    mine = groups.pop(uid, None)
    others = sorted(groups.values(), key=lambda g: (g['unseen'] > 0, g['latest_ts']), reverse=True)
    unseen_total = sum(g['unseen'] for g in others)
    return json_out({'ok': True, 'mine': mine, 'others': others, 'unseen_total': unseen_total})


@api_view(post=True)
def post_status(request, uid):
    """Post a text status (content + bg_color) or a photo status (file + caption). Lives 24 hours."""
    # housekeeping: remove expired statuses and their files
    for old in q_all('SELECT id,file_path FROM statuses WHERE created_at<=NOW()-INTERVAL 24 HOUR'):
        delete_upload_file(old['file_path'])
        execute('DELETE FROM statuses WHERE id=%s', [old['id']])
    if q_val('SELECT COUNT(*) FROM statuses WHERE user_id=%s', [uid]) >= 30:
        raise ApiError('You have reached the limit of 30 active status updates')

    stype = request.POST.get('type', 'text')
    if stype == 'text':
        text = request.POST.get('content', '').strip()
        if text == '':
            raise ApiError('Write something for your status')
        if len(text) > 700:
            raise ApiError('Status text is too long (max 700 characters)')
        color = request.POST.get('bg_color', '')
        if not re.match(r'^#[0-9a-fA-F]{6}$', color):
            color = '#075E54'
        _, new_id = execute("INSERT INTO statuses (user_id,type,content,bg_color,created_at) VALUES (%s,'text',%s,%s,NOW())", [uid, text, color])
    elif stype == 'image':
        f = request.FILES.get('file')
        if not f:
            raise ApiError('Choose a photo')
        try:
            up = handle_upload(f, 'status')
        except UploadError as e:
            raise ApiError(str(e))
        caption = request.POST.get('caption', '').strip()[:200]
        _, new_id = execute("INSERT INTO statuses (user_id,type,file_path,caption,created_at) VALUES (%s,'image',%s,%s,NOW())",
                            [uid, up['path'], caption or None])
    else:
        raise ApiError('Invalid status type')
    return json_out({'ok': True, 'id': int(new_id)})


@api_view(post=True)
def view_status(request, uid):
    status_id = to_int(request.POST.get('status_id'))
    s = status_visible(status_id, uid)
    if not s:
        raise ApiError('Status not available', 404)
    if int(s['user_id']) != uid:
        execute('INSERT IGNORE INTO status_views (status_id,user_id,viewed_at) VALUES (%s,%s,NOW())', [status_id, uid])
    return json_out({'ok': True})


@api_view()
def get_status_viewers(request, uid):
    status_id = to_int(request.GET.get('status_id'))
    s = status_visible(status_id, uid)
    if not s or int(s['user_id']) != uid:
        raise ApiError('Only the owner can see who viewed a status', 403)
    rows = q_all("""SELECT u.id,u.full_name,u.avatar,UNIX_TIMESTAMP(v.viewed_at) ts
        FROM status_views v JOIN users u ON u.id=v.user_id WHERE v.status_id=%s ORDER BY v.viewed_at DESC""", [status_id])
    viewers = [{'id': int(r['id']), 'name': r['full_name'], 'avatar': avatar_url(r['avatar']), 'ts': int(r['ts'])} for r in rows]
    return json_out({'ok': True, 'viewers': viewers})


@api_view(post=True)
def delete_status(request, uid):
    status_id = to_int(request.POST.get('status_id'))
    s = q_one('SELECT id,file_path FROM statuses WHERE id=%s AND user_id=%s', [status_id, uid])
    if not s:
        raise ApiError('Status not found', 404)
    execute('DELETE FROM statuses WHERE id=%s', [status_id])
    delete_upload_file(s['file_path'])
    return json_out({'ok': True})
