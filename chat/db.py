"""Tiny raw-SQL helpers on top of Django's connection (queries are 1:1 ports of the PHP version)."""
import datetime
import re
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import connection


def _sqlite_datetime(value):
    if isinstance(value, datetime.datetime):
        parsed = value
    else:
        parsed = datetime.datetime.fromisoformat(str(value))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=ZoneInfo(settings.TIME_ZONE))
    return parsed


def _sqlite_now():
    return datetime.datetime.now(ZoneInfo(settings.TIME_ZONE)).replace(tzinfo=None).strftime('%Y-%m-%d %H:%M:%S')


def _sqlite_unix_timestamp(value):
    if value is None:
        return None
    return int(_sqlite_datetime(value).timestamp())


def _sqlite_timestampdiff(unit, start, end):
    seconds = (_sqlite_datetime(end) - _sqlite_datetime(start)).total_seconds()
    divisors = {'SECOND': 1, 'MINUTE': 60, 'HOUR': 3600, 'DAY': 86400}
    return int(seconds / divisors[unit.upper()])


def _prepare_sql(sql):
    if connection.vendor != 'sqlite':
        return sql

    sql = re.sub(
        r'NOW\(\)\s*-\s*INTERVAL\s+(\d+)\s+(SECOND|MINUTE|HOUR|DAY)',
        lambda match: "datetime(NOW(), '-{} {}')".format(match.group(1), match.group(2).lower()),
        sql,
        flags=re.IGNORECASE,
    )
    sql = re.sub(r'\bINSERT\s+IGNORE\s+INTO\b', 'INSERT OR IGNORE INTO', sql, flags=re.IGNORECASE)
    sql = re.sub(
        r'\bTIMESTAMPDIFF\(\s*(SECOND|MINUTE|HOUR|DAY)\s*,',
        lambda match: "TIMESTAMPDIFF('{}',".format(match.group(1).upper()),
        sql,
        flags=re.IGNORECASE,
    )
    sql = re.sub(
        r'\bON DUPLICATE KEY UPDATE\s+updated_at\s*=\s*NOW\(\)',
        'ON CONFLICT(chat_id,user_id) DO UPDATE SET updated_at=NOW()',
        sql,
        flags=re.IGNORECASE,
    )
    return sql


def _execute(cur, sql, params):
    if connection.vendor == 'sqlite':
        db = connection.connection
        db.create_function('NOW', 0, _sqlite_now)
        db.create_function('UNIX_TIMESTAMP', 1, _sqlite_unix_timestamp)
        db.create_function('TIMESTAMPDIFF', 3, _sqlite_timestampdiff)
    cur.execute(_prepare_sql(sql), params)


def q_all(sql, params=None):
    """Run a SELECT, return a list of dicts."""
    with connection.cursor() as cur:
        _execute(cur, sql, params)
        cols = [c[0] for c in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def q_one(sql, params=None):
    rows = q_all(sql, params)
    return rows[0] if rows else None


def q_val(sql, params=None):
    with connection.cursor() as cur:
        _execute(cur, sql, params)
        row = cur.fetchone()
        return row[0] if row else None


def execute(sql, params=None):
    """Run INSERT/UPDATE/DELETE. Returns (rowcount, lastrowid)."""
    with connection.cursor() as cur:
        _execute(cur, sql, params)
        return cur.rowcount, cur.lastrowid
