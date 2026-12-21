from django.db import migrations


DEMO_USERS = (
    ('alice', 'alice@example.com', 'Alice Johnson', 'Hey there! I am using ChatApp'),
    ('bob', 'bob@example.com', 'Bob Smith', 'Busy building things'),
    ('charlie', 'charlie@example.com', 'Charlie Brown', 'Coffee first, chat later'),
)
PASSWORD_HASH = '$2b$12$vUFvMa/nSdLQhULMOd0vPuo3NACbgsq5.PyOJr6AEfJsZiGnduNTi'


def seed_demo_users(apps, schema_editor):
    User = apps.get_model('chat', 'User')
    database = schema_editor.connection.alias
    for username, email, full_name, about in DEMO_USERS:
        User.objects.using(database).get_or_create(
            username=username,
            defaults={
                'email': email,
                'password': PASSWORD_HASH,
                'full_name': full_name,
                'about': about,
            },
        )


class Migration(migrations.Migration):
    dependencies = [
        ('chat', '0002_alter_chat_created_at_alter_chatmember_is_admin_and_more'),
    ]

    operations = [
        migrations.RunPython(seed_demo_users, migrations.RunPython.noop),
    ]
