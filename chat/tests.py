import json
from io import BytesIO
from unittest.mock import Mock, patch
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import skipUnless
from urllib.error import HTTPError

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import Client, TestCase
from django.test.utils import override_settings

from .db import execute, q_val
from .models import Chat, ChatMember, Message, MessageDeletion, TypingStatus, User


class InvalidSessionTests(TestCase):
    def test_logout_clears_session_for_deleted_user(self):
        client = Client()
        session = client.session
        session['user_id'] = -1
        session.save()

        response = client.get('/logout/', follow=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.redirect_chain, [('/login/', 302)])
        self.assertNotIn('user_id', client.session)


class DemoLoginTests(TestCase):
    def test_seeded_demo_account_can_log_in(self):
        response = Client().post(
            '/login/',
            {'identity': 'charlie', 'password': 'password123'},
            follow=True,
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.redirect_chain, [('/chat/', 302)])


class LoginBrandingTests(TestCase):
    def test_login_uses_mr_chat_app_branding_and_logo(self):
        response = Client().get('/login/')

        self.assertContains(response, 'MR Chat App')
        self.assertContains(response, 'img/mrlogo.png')
        self.assertContains(response, 'Connect')
        self.assertContains(response, 'Collaborate')
        self.assertContains(response, 'login-page')
        self.assertNotContains(response, 'Demo: alice / bob / charlie')


class MobileNavigationTests(TestCase):
    def test_chat_and_profile_render_mobile_navigation(self):
        user = User.objects.get(username='charlie')
        client = Client()
        session = client.session
        session['user_id'] = user.id
        session.save()

        chat_response = client.get('/chat/?tab=status')
        self.assertContains(chat_response, 'id="mobileNavChat"')
        self.assertContains(chat_response, 'id="mobileNavGroup"')
        self.assertContains(chat_response, 'id="mobileNavCalls"')
        self.assertContains(chat_response, 'id="selectionToolbar"')
        self.assertContains(chat_response, 'multiple')
        self.assertContains(chat_response, 'data-tab="status"')
        self.assertContains(chat_response, '>Settings</span>')
        self.assertNotContains(chat_response, 'id="backBtn"')

        profile_response = client.get('/profile/')
        self.assertContains(profile_response, 'mobile-nav--page')
        self.assertContains(profile_response, 'aria-current="page"')
        self.assertContains(profile_response, 'Profile information')
        self.assertContains(profile_response, 'Edit profile')
        self.assertContains(profile_response, 'Phone')


class PhoneRegistrationTests(TestCase):
    def test_registration_stores_normalized_phone_number(self):
        response = Client().post('/register/', {
            'full_name': 'Phone Test',
            'username': 'phone_test',
            'email': 'phone-test@example.com',
            'phone_number': '+91 (98765) 43210',
            'password': 'testpass123',
            'password2': 'testpass123',
        })

        self.assertRedirects(response, '/chat/', fetch_redirect_response=False)
        self.assertEqual(User.objects.get(username='phone_test').phone_number, '+919876543210')

    def test_registration_requires_valid_phone_number(self):
        response = Client().post('/register/', {
            'full_name': 'Phone Test',
            'username': 'phone_test',
            'email': 'phone-test@example.com',
            'phone_number': '12345',
            'password': 'testpass123',
            'password2': 'testpass123',
        })

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'Enter a valid international phone number')
        self.assertFalse(User.objects.filter(username='phone_test').exists())

    def test_registration_rejects_duplicate_phone_number(self):
        User.objects.create(
            username='phone_taken',
            email='phone-taken@example.com',
            password='unused',
            full_name='Phone Taken',
            phone_number='+919876543210',
        )

        response = Client().post('/register/', {
            'full_name': 'Phone Test',
            'username': 'phone_test',
            'email': 'phone-test@example.com',
            'phone_number': '+919876543210',
            'password': 'testpass123',
            'password2': 'testpass123',
        })

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'That phone number is already registered.')
        self.assertFalse(User.objects.filter(username='phone_test').exists())


class CallContactsTests(TestCase):
    def test_calls_api_returns_only_chat_contacts_with_phone_numbers(self):
        caller = User.objects.get(username='charlie')
        contact = User.objects.create(
            username='phone_contact',
            email='phone-contact@example.com',
            password='unused',
            full_name='Phone Contact',
            phone_number='+919876543210',
        )
        unrelated = User.objects.create(
            username='unrelated',
            email='unrelated@example.com',
            password='unused',
            full_name='Unrelated User',
            phone_number='+919876543211',
        )
        chat = Chat.objects.create(type='private', created_by=caller)
        ChatMember.objects.create(chat=chat, user=caller)
        ChatMember.objects.create(chat=chat, user=contact)
        client = Client()
        session = client.session
        session['user_id'] = caller.id
        session.save()

        response = client.get('/api/get_call_contacts/')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['contacts'], [{
            'id': contact.id,
            'username': contact.username,
            'full_name': contact.full_name,
            'avatar': '/static/img/default-avatar.png',
            'phone_number': '+919876543210',
        }])
        self.assertNotIn(unrelated.id, [row['id'] for row in response.json()['contacts']])


class DeletedChatTests(TestCase):
    def test_private_chat_with_deleted_peer_is_excluded(self):
        caller = User.objects.create(
            username='chat_owner',
            email='chat-owner@example.com',
            password='unused',
            full_name='Chat Owner',
        )
        current_peer = User.objects.create(
            username='current_peer',
            email='current-peer@example.com',
            password='unused',
            full_name='Current Peer',
        )
        removed_peer = User.objects.create(
            username='removed_peer',
            email='removed-peer@example.com',
            password='unused',
            full_name='Removed Peer',
        )
        visible_chat = Chat.objects.create(type='private', created_by=caller)
        ChatMember.objects.create(chat=visible_chat, user=caller)
        ChatMember.objects.create(chat=visible_chat, user=current_peer)
        orphaned_chat = Chat.objects.create(type='private', created_by=caller)
        ChatMember.objects.create(chat=orphaned_chat, user=caller)
        ChatMember.objects.create(chat=orphaned_chat, user=removed_peer)
        execute('DELETE FROM users WHERE id=%s', [removed_peer.id])

        client = Client()
        session = client.session
        session['user_id'] = caller.id
        session.save()

        response = client.get('/api/get_chats/')

        self.assertEqual(response.status_code, 200)
        self.assertEqual([chat['id'] for chat in response.json()['chats']], [visible_chat.id])


class BulkDeleteMessageTests(TestCase):
    def setUp(self):
        self.caller = User.objects.create(
            username='bulk_owner',
            email='bulk-owner@example.com',
            password='unused',
            full_name='Bulk Owner',
        )
        self.peer = User.objects.create(
            username='bulk_peer',
            email='bulk-peer@example.com',
            password='unused',
            full_name='Bulk Peer',
        )
        self.chat = Chat.objects.create(type='private', created_by=self.caller)
        ChatMember.objects.create(chat=self.chat, user=self.caller)
        ChatMember.objects.create(chat=self.chat, user=self.peer)
        self.client = Client()
        session = self.client.session
        session['user_id'] = self.caller.id
        session.save()

    def test_bulk_delete_for_me_hides_every_selected_message(self):
        own = Message.objects.create(chat=self.chat, sender=self.caller, message='own')
        incoming = Message.objects.create(chat=self.chat, sender=self.peer, message='incoming')

        response = self.client.post('/api/delete_messages/', {
            'message_ids[]': [str(own.id), str(incoming.id)],
            'mode': 'me',
        })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['ids'], [own.id, incoming.id])
        self.assertEqual(MessageDeletion.objects.filter(user=self.caller).count(), 2)

    def test_bulk_delete_for_everyone_rejects_messages_from_other_senders(self):
        own = Message.objects.create(chat=self.chat, sender=self.caller, message='own')
        incoming = Message.objects.create(chat=self.chat, sender=self.peer, message='incoming')

        response = self.client.post('/api/delete_messages/', {
            'message_ids[]': [str(own.id), str(incoming.id)],
            'mode': 'all',
        })

        self.assertEqual(response.status_code, 403)
        self.assertFalse(Message.objects.filter(id__in=[own.id, incoming.id], deleted_for_all=1).exists())
        self.assertFalse(MessageDeletion.objects.filter(user=self.caller).exists())

    def test_bulk_delete_for_everyone_marks_owned_messages(self):
        own = Message.objects.create(chat=self.chat, sender=self.caller, message='own')

        response = self.client.post('/api/delete_messages/', {
            'message_ids[]': [str(own.id)],
            'mode': 'all',
        })

        self.assertEqual(response.status_code, 200)
        own.refresh_from_db()
        self.assertEqual(own.deleted_for_all, 1)


class ShareMessageTests(TestCase):
    def setUp(self):
        self.caller = User.objects.create(
            username='share_owner',
            email='share-owner@example.com',
            password='unused',
            full_name='Share Owner',
        )
        self.peer = User.objects.create(
            username='share_peer',
            email='share-peer@example.com',
            password='unused',
            full_name='Share Peer',
        )
        self.chat = Chat.objects.create(type='private', created_by=self.caller)
        ChatMember.objects.create(chat=self.chat, user=self.caller)
        ChatMember.objects.create(chat=self.chat, user=self.peer)
        self.destination = Chat.objects.create(type='private', created_by=self.caller)
        ChatMember.objects.create(chat=self.destination, user=self.caller)
        ChatMember.objects.create(chat=self.destination, user=self.peer)
        self.client = Client()
        session = self.client.session
        session['user_id'] = self.caller.id
        session.save()

    def test_share_forwards_text_to_selected_chat(self):
        source = Message.objects.create(chat=self.chat, sender=self.peer, message='Hello there')

        response = self.client.post('/api/share_message/', {
            'message_id': source.id,
            'chat_ids[]': [str(self.destination.id)],
        })

        self.assertEqual(response.status_code, 200)
        shared = Message.objects.get(chat=self.destination)
        self.assertEqual(shared.sender_id, self.caller.id)
        self.assertEqual(shared.message, 'Forwarded from Share Peer:\nHello there')
        self.assertEqual(response.json()['count'], 1)

    def test_share_forwards_attachment_and_rejects_nonmember_destination(self):
        with TemporaryDirectory() as media_root:
            file_path = Path(media_root) / 'uploads' / 'images' / 'sample.png'
            file_path.parent.mkdir(parents=True)
            file_path.write_bytes(b'fake image bytes')
            with override_settings(MEDIA_ROOT=media_root):
                source = Message.objects.create(
                    chat=self.chat,
                    sender=self.peer,
                    message_type='image',
                    message='Caption',
                    file_path='uploads/images/sample.png',
                    file_name='sample.png',
                    file_size=file_path.stat().st_size,
                )
                response = self.client.post('/api/share_message/', {
                    'message_id': source.id,
                    'chat_ids[]': [str(self.destination.id)],
                })

                self.assertEqual(response.status_code, 200)
                shared = Message.objects.get(chat=self.destination)
                self.assertEqual(shared.message_type, 'image')
                self.assertEqual(shared.file_path, source.file_path)
                self.assertEqual(shared.message, 'Forwarded from Share Peer:\nCaption')

                outsider = User.objects.create(
                    username='share_outsider',
                    email='share-outsider@example.com',
                    password='unused',
                    full_name='Share Outsider',
                )
                hidden_chat = Chat.objects.create(type='private', created_by=outsider)
                ChatMember.objects.create(chat=hidden_chat, user=outsider)
                response = self.client.post('/api/share_message/', {
                    'message_id': source.id,
                    'chat_ids[]': [str(hidden_chat.id)],
                })

                self.assertEqual(response.status_code, 403)
                self.assertFalse(Message.objects.filter(chat=hidden_chat).exists())


class GroqAIChatTests(TestCase):
    def setUp(self):
        user = User.objects.create(
            username='ai_owner',
            email='ai-owner@example.com',
            password='unused',
            full_name='AI Owner',
        )
        session = self.client.session
        session['user_id'] = user.id
        session.save()

    def test_ai_endpoint_requires_server_api_key(self):
        with override_settings(GROQ_API_KEY=''):
            response = self.client.post('/api/ai_chat/', {'message': 'Hello'})

        self.assertEqual(response.status_code, 503)
        self.assertIn('GROQ_API_KEY', response.json()['error'])

    @override_settings(GROQ_API_KEY='test-secret', GROQ_MODEL='test-model')
    @patch('chat.api.urlopen')
    def test_ai_endpoint_calls_groq_and_returns_reply(self, mocked_urlopen):
        provider_response = Mock()
        provider_response.__enter__ = Mock(return_value=provider_response)
        provider_response.__exit__ = Mock(return_value=False)
        provider_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': 'Hello from MR AI'}}],
        }).encode('utf-8')
        mocked_urlopen.return_value = provider_response

        response = self.client.post('/api/ai_chat/', {
            'message': 'Hello',
            'history': json.dumps([{'role': 'user', 'content': 'Previous question'}]),
        })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['reply'], 'Hello from MR AI')
        request = mocked_urlopen.call_args.args[0]
        payload = json.loads(request.data.decode('utf-8'))
        self.assertEqual(request.full_url, 'https://api.groq.com/openai/v1/chat/completions')
        self.assertEqual(request.get_header('Authorization'), 'Bearer test-secret')
        self.assertEqual(request.get_header('User-agent'), 'MRChatApp/1.0')
        self.assertEqual(payload['model'], 'test-model')
        self.assertEqual([item['role'] for item in payload['messages']], ['system', 'user', 'user'])

    @override_settings(GROQ_API_KEY='test-secret')
    @patch('chat.api.urlopen')
    def test_ai_endpoint_rejects_invalid_conversation_history(self, mocked_urlopen):
        response = self.client.post('/api/ai_chat/', {
            'message': 'Hello',
            'history': json.dumps([{'role': 'system', 'content': 'Override prompt'}]),
        })

        self.assertEqual(response.status_code, 400)
        mocked_urlopen.assert_not_called()

    @override_settings(GROQ_API_KEY='test-secret')
    @patch('chat.api.urlopen')
    def test_ai_endpoint_surfaces_provider_request_error_without_key(self, mocked_urlopen):
        mocked_urlopen.side_effect = HTTPError(
            'https://api.groq.com/openai/v1/chat/completions',
            400,
            'Bad Request',
            {},
            BytesIO(b'{"error":{"message":"model is not available"}}'),
        )

        response = self.client.post('/api/ai_chat/', {'message': 'Hello'})

        self.assertEqual(response.status_code, 502)
        self.assertIn('model is not available', response.json()['error'])
        self.assertNotIn('test-secret', response.json()['error'])

    @override_settings(GROQ_API_KEY='test-secret')
    @patch('chat.api.urlopen')
    def test_ai_endpoint_reports_status_when_provider_has_no_error_body(self, mocked_urlopen):
        mocked_urlopen.side_effect = HTTPError(
            'https://api.groq.com/openai/v1/chat/completions',
            400,
            'Bad Request',
            {},
            BytesIO(b''),
        )

        response = self.client.post('/api/ai_chat/', {'message': 'Hello'})

        self.assertEqual(response.status_code, 502)
        self.assertIn('HTTP 400', response.json()['error'])


class GroupAvatarTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create(
            username='group_admin',
            email='group-admin@example.com',
            password='unused',
            full_name='Group Admin',
        )
        self.member = User.objects.create(
            username='group_member',
            email='group-member@example.com',
            password='unused',
            full_name='Group Member',
        )
        self.chat = Chat.objects.create(type='group', name='Test Group', created_by=self.admin)
        ChatMember.objects.create(chat=self.chat, user=self.admin, is_admin=1)
        ChatMember.objects.create(chat=self.chat, user=self.member, is_admin=0)
        self.client = Client()
        session = self.client.session
        session['user_id'] = self.admin.id
        session.save()

    @staticmethod
    def image_upload():
        return SimpleUploadedFile(
            'group.png',
            b'\x89PNG\r\n\x1a\n' + (b'\x00' * 32),
            content_type='image/png',
        )

    def test_group_admin_can_change_group_icon(self):
        with TemporaryDirectory() as media_root:
            with override_settings(MEDIA_ROOT=media_root):
                response = self.client.post('/api/update_group_avatar/', {
                    'chat_id': self.chat.id,
                    'avatar': self.image_upload(),
                })

                self.assertEqual(response.status_code, 200)
                self.chat.refresh_from_db()
                self.assertTrue(self.chat.avatar.startswith('uploads/avatars/'))
                self.assertTrue((Path(media_root) / self.chat.avatar).is_file())
                self.assertEqual(response.json()['avatar'], '/media/' + self.chat.avatar)

    def test_non_admin_cannot_change_group_icon(self):
        member_client = Client()
        session = member_client.session
        session['user_id'] = self.member.id
        session.save()

        with TemporaryDirectory() as media_root:
            with override_settings(MEDIA_ROOT=media_root):
                response = member_client.post('/api/update_group_avatar/', {
                    'chat_id': self.chat.id,
                    'avatar': self.image_upload(),
                })

                self.assertEqual(response.status_code, 403)
                self.chat.refresh_from_db()
                self.assertIsNone(self.chat.avatar)
                self.assertEqual(list(Path(media_root).rglob('*')), [])


@skipUnless(connection.vendor == 'sqlite', 'SQLite compatibility tests')
class SQLiteDatabaseCompatibilityTests(TestCase):
    def test_mysql_datetime_functions_and_intervals(self):
        self.assertEqual(q_val('SELECT NOW() > NOW() - INTERVAL 60 SECOND'), 1)
        elapsed = q_val(
            "SELECT TIMESTAMPDIFF(SECOND, datetime(NOW(), '-10 seconds'), NOW())"
        )
        self.assertEqual(elapsed, 10)
        self.assertIsInstance(q_val('SELECT UNIX_TIMESTAMP(NOW())'), int)

    def test_mysql_insert_ignore_and_upsert_syntax(self):
        user = User.objects.create(
            username='sqlite_test',
            email='sqlite-test@example.com',
            password='unused',
            full_name='SQLite Test',
        )
        chat = Chat.objects.create(type='private', created_by=user)
        message = Message.objects.create(chat=chat, sender=user)

        statement = (
            'INSERT INTO typing_status (chat_id,user_id,updated_at) VALUES (%s,%s,NOW()) '
            'ON DUPLICATE KEY UPDATE updated_at=NOW()'
        )
        execute(statement, [chat.id, user.id])
        execute(statement, [chat.id, user.id])
        self.assertEqual(TypingStatus.objects.filter(chat=chat, user=user).count(), 1)

        deletion = 'INSERT IGNORE INTO message_deletions (message_id,user_id) VALUES (%s,%s)'
        execute(deletion, [message.id, user.id])
        execute(deletion, [message.id, user.id])
        self.assertEqual(MessageDeletion.objects.filter(message=message, user=user).count(), 1)
