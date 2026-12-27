"""SQLite storage: users, sessions and progress.

A visitor becomes a guest user when there is first something to save. Creating an account
turns that guest into a named user, so nothing learned before signing up is lost.
"""

import hashlib
import json
import os
import secrets
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

SESSION_SECONDS = 90 * 24 * 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT UNIQUE COLLATE NOCASE,      -- NULL for guests
    password TEXT,
    last_lesson TEXT,
    created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,              -- never the token itself
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    quiz_best INTEGER,
    lab_tasks TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, lesson)
);
CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    score INTEGER NOT NULL,
    total INTEGER NOT NULL,
    taken INTEGER NOT NULL
);
"""


def database_path() -> Path:
    return Path(os.environ.get("SCHOOL_DB", Path(__file__).parent / "data" / "school.db"))


def connect() -> sqlite3.Connection:
    # FastAPI may run one request on several threads, but never at the same time.
    con = sqlite3.connect(database_path(), timeout=10, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


def setup() -> None:
    database_path().parent.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as con, con:
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript(SCHEMA)
        con.execute("DELETE FROM sessions WHERE expires < ?", (int(time.time()),))
        con.execute("DELETE FROM users WHERE username IS NULL AND id NOT IN (SELECT user_id FROM sessions)")


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency: one connection per request."""
    con = connect()
    try:
        yield con
    finally:
        con.close()


# ---------- passwords and sessions ----------


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}${_scrypt(password, salt).hex()}"


# Compared against when the username does not exist, so both cases take equally long.
_NOBODY = hash_password(secrets.token_hex())


def check_password(password: str, stored: str | None) -> bool:
    salt, digest = (stored or _NOBODY).split("$")
    same = secrets.compare_digest(_scrypt(password, bytes.fromhex(salt)).hex(), digest)
    return same and stored is not None


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(con: sqlite3.Connection, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    con.execute(
        "INSERT INTO sessions VALUES (?, ?, ?)", (_token_hash(token), user_id, int(time.time()) + SESSION_SECONDS)
    )
    return token


def session_user(con: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    if not token:
        return None
    return con.execute(
        "SELECT users.* FROM sessions JOIN users ON users.id = user_id WHERE token_hash = ? AND expires > ?",
        (_token_hash(token), int(time.time())),
    ).fetchone()


def end_session(con: sqlite3.Connection, token: str) -> None:
    con.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))


def new_guest(con: sqlite3.Connection) -> int:
    return con.execute("INSERT INTO users (created) VALUES (?)", (int(time.time()),)).lastrowid


# ---------- progress ----------


def progress(con: sqlite3.Connection, user_id: int) -> dict:
    out: dict = {"done": {}, "quiz": {}, "lab": {}, "last": None, "exams": []}
    for row in con.execute("SELECT * FROM progress WHERE user_id = ?", (user_id,)):
        if row["done"]:
            out["done"][row["lesson"]] = 1
        if row["quiz_best"] is not None:
            out["quiz"][row["lesson"]] = row["quiz_best"]
        if tasks := json.loads(row["lab_tasks"]):
            out["lab"][row["lesson"]] = tasks
    out["last"] = con.execute("SELECT last_lesson FROM users WHERE id = ?", (user_id,)).fetchone()[0]
    exams = con.execute(
        "SELECT score, total, taken FROM exams WHERE user_id = ? ORDER BY taken DESC, id DESC LIMIT 10", (user_id,)
    )
    out["exams"] = [dict(row) for row in exams]
    return out


def save(
    con: sqlite3.Connection,
    user_id: int,
    lesson: str,
    *,
    done: bool | None = None,
    quiz: int | None = None,
    tasks: list[int] | None = None,
) -> None:
    """Change only what is given. A quiz keeps its best score, and lab tasks are added to the ones already solved."""
    con.execute("INSERT OR IGNORE INTO progress (user_id, lesson) VALUES (?, ?)", (user_id, lesson))
    key = (user_id, lesson)
    if done is not None:
        con.execute("UPDATE progress SET done = ? WHERE user_id = ? AND lesson = ?", (int(done), *key))
    if quiz is not None:
        con.execute(
            "UPDATE progress SET quiz_best = max(coalesce(quiz_best, 0), ?) WHERE user_id = ? AND lesson = ?",
            (quiz, *key),
        )
    if tasks:
        old = con.execute("SELECT lab_tasks FROM progress WHERE user_id = ? AND lesson = ?", key).fetchone()[0]
        merged = json.dumps(sorted(set(json.loads(old)) | set(tasks)))
        con.execute("UPDATE progress SET lab_tasks = ? WHERE user_id = ? AND lesson = ?", (merged, *key))


def merge_guest(con: sqlite3.Connection, guest_id: int, user_id: int) -> None:
    """Signing in to an account keeps what was done as a guest just before."""
    had = progress(con, guest_id)
    for lesson in {*had["done"], *had["quiz"], *had["lab"]}:
        save(
            con,
            user_id,
            lesson,
            done=True if lesson in had["done"] else None,
            quiz=had["quiz"].get(lesson),
            tasks=had["lab"].get(lesson),
        )
    con.execute("UPDATE exams SET user_id = ? WHERE user_id = ?", (user_id, guest_id))
    if had["last"]:
        con.execute("UPDATE users SET last_lesson = ? WHERE id = ?", (had["last"], user_id))
    con.execute("DELETE FROM users WHERE id = ?", (guest_id,))


def reset(con: sqlite3.Connection, user_id: int) -> None:
    con.execute("DELETE FROM progress WHERE user_id = ?", (user_id,))
    con.execute("DELETE FROM exams WHERE user_id = ?", (user_id,))
    con.execute("UPDATE users SET last_lesson = NULL WHERE id = ?", (user_id,))
