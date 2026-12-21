from django.urls import path

from . import api, views

urlpatterns = [
    # pages
    path('', views.index, name='index'),
    path('login/', views.login_view, name='login'),
    path('register/', views.register_view, name='register'),
    path('logout/', views.logout_view, name='logout'),
    path('profile/', views.profile_view, name='profile'),
    path('chat/', views.chat_view, name='chat'),

    # JSON API (same names as the PHP files in api/, without .php)
    path('api/get_call_contacts/', api.get_call_contacts),
    path('api/get_chats/', api.get_chats),
    path('api/search_users/', api.search_users),
    path('api/create_group/', api.create_group),
    path('api/get_group_members/', api.get_group_members),
    path('api/update_group_avatar/', api.update_group_avatar),
    path('api/add_group_member/', api.add_group_member),
    path('api/remove_group_member/', api.remove_group_member),
    path('api/fetch_messages/', api.fetch_messages),
    path('api/send_message/', api.send_message),
    path('api/ai_chat/', api.ai_chat),
    path('api/share_message/', api.share_message),
    path('api/upload_file/', api.upload_file),
    path('api/edit_message/', api.edit_message),
    path('api/delete_message/', api.delete_message),
    path('api/delete_messages/', api.delete_messages),
    path('api/mark_read/', api.mark_read),
    path('api/typing/', api.typing),
    path('api/presence/', api.presence),
    path('api/get_statuses/', api.get_statuses),
    path('api/post_status/', api.post_status),
    path('api/view_status/', api.view_status),
    path('api/get_status_viewers/', api.get_status_viewers),
    path('api/delete_status/', api.delete_status),
]
