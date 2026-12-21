"""Models for the chat database schema."""
from django.db import models
from django.db.models.functions import Now
from django.utils import timezone


class User(models.Model):
    id = models.AutoField(primary_key=True)
    username = models.CharField(max_length=50, unique=True)
    email = models.CharField(max_length=100, unique=True)
    password = models.CharField(max_length=255)
    full_name = models.CharField(max_length=100)
    phone_number = models.CharField(max_length=16, default='', db_default='')
    avatar = models.CharField(max_length=255, null=True, blank=True)
    about = models.CharField(max_length=255, null=True, blank=True, default='Hey there! I am using ChatApp',
                             db_default='Hey there! I am using ChatApp')
    is_online = models.SmallIntegerField(default=0, db_default=0)
    last_seen = models.DateTimeField(null=True, blank=True, default=timezone.now, db_default=Now())
    created_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'users'

    def __str__(self):
        return self.username


class Chat(models.Model):
    TYPES = [('private', 'private'), ('group', 'group')]
    id = models.AutoField(primary_key=True)
    type = models.CharField(max_length=10, choices=TYPES)
    name = models.CharField(max_length=100, null=True, blank=True)
    avatar = models.CharField(max_length=255, null=True, blank=True)
    created_by = models.ForeignKey(User, db_column='created_by', null=True, blank=True,
                                   on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    created_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'chats'


class ChatMember(models.Model):
    id = models.AutoField(primary_key=True)
    chat = models.ForeignKey(Chat, db_column='chat_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    is_admin = models.SmallIntegerField(default=0, db_default=0)
    joined_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'chat_members'
        constraints = [
            models.UniqueConstraint(fields=('chat', 'user'), name='uq_chat_member_user'),
        ]


class Message(models.Model):
    TYPES = [('text', 'text'), ('image', 'image'), ('document', 'document')]
    id = models.AutoField(primary_key=True)
    chat = models.ForeignKey(Chat, db_column='chat_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    sender = models.ForeignKey(User, db_column='sender_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    message_type = models.CharField(max_length=10, choices=TYPES, default='text', db_default='text')
    message = models.TextField(null=True, blank=True)
    file_path = models.CharField(max_length=255, null=True, blank=True)
    file_name = models.CharField(max_length=255, null=True, blank=True)
    file_size = models.IntegerField(null=True, blank=True)
    reply_to = models.ForeignKey('self', db_column='reply_to_id', null=True, blank=True,
                                 on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    is_edited = models.SmallIntegerField(default=0, db_default=0)
    deleted_for_all = models.SmallIntegerField(default=0, db_default=0)
    created_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'messages'


class MessageRead(models.Model):
    id = models.AutoField(primary_key=True)
    message = models.ForeignKey(Message, db_column='message_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    read_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'message_reads'
        constraints = [
            models.UniqueConstraint(fields=('message', 'user'), name='uq_message_read_user'),
        ]


class MessageDeletion(models.Model):
    id = models.AutoField(primary_key=True)
    message = models.ForeignKey(Message, db_column='message_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')

    class Meta:
        db_table = 'message_deletions'
        constraints = [
            models.UniqueConstraint(fields=('message', 'user'), name='uq_message_deletion_user'),
        ]


class TypingStatus(models.Model):
    id = models.AutoField(primary_key=True)
    chat = models.ForeignKey(Chat, db_column='chat_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    updated_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'typing_status'
        constraints = [
            models.UniqueConstraint(fields=('chat', 'user'), name='uq_typing_status_user'),
        ]


class Status(models.Model):
    TYPES = [('text', 'text'), ('image', 'image')]
    id = models.AutoField(primary_key=True)
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    type = models.CharField(max_length=10, choices=TYPES, default='text', db_default='text')
    content = models.TextField(null=True, blank=True)
    bg_color = models.CharField(max_length=7, null=True, blank=True, default='#075E54', db_default='#075E54')
    file_path = models.CharField(max_length=255, null=True, blank=True)
    caption = models.CharField(max_length=200, null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'statuses'


class StatusView(models.Model):
    id = models.AutoField(primary_key=True)
    status = models.ForeignKey(Status, db_column='status_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    user = models.ForeignKey(User, db_column='user_id', on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')
    viewed_at = models.DateTimeField(default=timezone.now, db_default=Now())

    class Meta:
        db_table = 'status_views'
        constraints = [
            models.UniqueConstraint(fields=('status', 'user'), name='uq_status_view_user'),
        ]
