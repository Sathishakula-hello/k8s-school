"""Kube School API. It also serves the website from ../frontend. Interactive docs are at /docs."""

import sqlite3
import time
from collections import defaultdict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import content
import db

COOKIE = "school_session"
PASS = 70
FRONTEND = Path(__file__).parent.parent / "frontend"


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    db.setup()
    yield


app = FastAPI(title="Kube School", lifespan=lifespan)
Db = Annotated[sqlite3.Connection, Depends(db.get_db)]


@app.middleware("http")
async def headers(request: Request, call_next):
    response = await call_next(request)
    # Pages may be kept but are checked each time. Personal answers are never kept.
    response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api/") else "no-cache"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


# ---------- who is asking ----------


def current_user(request: Request, con: Db) -> sqlite3.Row | None:
    return db.session_user(con, request.cookies.get(COOKIE))


User = Annotated[sqlite3.Row | None, Depends(current_user)]


def set_cookie(request: Request, response: Response, token: str) -> None:
    # Behind a hosting proxy the app itself sees http, and the proxy reports the real scheme.
    https = "https" in (request.url.scheme, request.headers.get("x-forwarded-proto"))
    response.set_cookie(COOKIE, token, max_age=db.SESSION_SECONDS, httponly=True, samesite="lax", secure=https)


def learner(request: Request, response: Response, con: Db, user: User) -> int:
    """The id of the user whose progress is saved. Starts a guest if there is none yet."""
    if user:
        return user["id"]
    with con:
        user_id = db.new_guest(con)
        token = db.new_session(con, user_id)
    set_cookie(request, response, token)
    return user_id


Learner = Annotated[int, Depends(learner)]


def lesson_or_404(lesson_id: str) -> content.Lesson:
    if lesson_id not in content.LESSONS:
        raise HTTPException(404, "There is no such lesson.")
    return content.LESSONS[lesson_id]


Lesson = Annotated[content.Lesson, Depends(lesson_or_404)]


# ---------- course ----------


@app.get("/api/course")
def course() -> dict:
    return {
        "questions": len(content.QUESTIONS),
        "modules": [
            {
                "id": m.id,
                "title": m.title,
                "blurb": m.blurb,
                "lessons": [{"id": x.id, "title": x.title, "mins": x.minutes} for x in m.lessons],
            }
            for m in content.MODULES
        ],
    }


@app.get("/api/lessons/{lesson_id}")
def read_lesson(lesson: Lesson) -> dict:
    return {
        "id": lesson.id,
        "body": lesson.body,
        "commands": lesson.commands,
        "quiz": [q.public() for q in lesson.quiz],
    }


@app.get("/api/commands")
def commands() -> list[dict]:
    return [{"lesson": x.id, "title": x.title, "commands": x.commands} for x in content.LESSONS.values()]


@app.get("/api/search")
def search(q: Annotated[str, Query(max_length=100)]) -> list[dict]:
    return [
        {"id": x.id, "title": x.title, "module": content.MODULE_TITLES[x.module]} for x in content.search(q)
    ]


# ---------- quizzes and the exam: graded here, so answers are not in the page ----------


class Choice(BaseModel):
    question: str
    choice: int = Field(ge=0, le=3)


class Answers(BaseModel):
    answers: dict[str, Annotated[int, Field(ge=0, le=3)]] = Field(max_length=100)


def grade(questions: list[content.Question], answers: dict[str, int]) -> dict:
    wrong = [q for q in questions if answers.get(q.id) != q.answer]
    right = len(questions) - len(wrong)
    percent = round(100 * right / len(questions))
    return {
        "right": right,
        "total": len(questions),
        "percent": percent,
        "passed": percent >= PASS,
        "review": [{"q": q.text, "answer": q.options[q.answer], "why": q.why} for q in wrong],
    }


@app.post("/api/quiz/check")
def check(body: Choice) -> dict:
    question = content.QUESTIONS.get(body.question)
    if not question:
        raise HTTPException(404, "There is no such question.")
    return {"correct": body.choice == question.answer, "answer": question.answer, "why": question.why}


@app.post("/api/lessons/{lesson_id}/quiz")
def submit_quiz(lesson: Lesson, body: Answers, con: Db, me: Learner) -> dict:
    result = grade(lesson.quiz, body.answers)
    with con:
        db.save(con, me, lesson.id, quiz=result["percent"], done=True if result["passed"] else None)
    return {**result, "progress": db.progress(con, me)}


@app.get("/api/exam")
def new_exam() -> list[dict]:
    return [q.public() for q in content.exam_questions()]


@app.post("/api/exam")
def submit_exam(body: Answers, con: Db, me: Learner) -> dict:
    questions = [content.QUESTIONS[i] for i in body.answers if i in content.QUESTIONS]
    if len(questions) != 2 * len(content.MODULES) or len(questions) != len(body.answers):
        raise HTTPException(422, "Send an answer for every exam question.")
    result = grade(questions, body.answers)
    modules = {m.title: [0, 0] for m in content.MODULES}
    for q in questions:
        score = modules[content.MODULE_TITLES[content.LESSONS[q.id.rsplit(".", 1)[0]].module]]
        score[0] += body.answers[q.id] == q.answer
        score[1] += 1
    with con:
        con.execute(
            "INSERT INTO exams (user_id, score, total, taken) VALUES (?, ?, ?, ?)",
            (me, result["right"], result["total"], int(time.time())),
        )
    return {**result, "modules": modules, "progress": db.progress(con, me)}


# ---------- progress ----------


class Done(BaseModel):
    done: bool


class Lab(BaseModel):
    tasks: list[Annotated[int, Field(ge=0, lt=50)]] = Field(max_length=50)
    complete: bool = False


@app.put("/api/lessons/{lesson_id}/done")
def mark_done(lesson: Lesson, body: Done, con: Db, me: Learner) -> dict:
    with con:
        db.save(con, me, lesson.id, done=body.done)
    return db.progress(con, me)


@app.put("/api/lessons/{lesson_id}/lab")
def save_lab(lesson: Lesson, body: Lab, con: Db, me: Learner) -> dict:
    with con:
        db.save(con, me, lesson.id, tasks=body.tasks, done=True if body.complete else None)
    return db.progress(con, me)


@app.put("/api/lessons/{lesson_id}/opened")
def opened(lesson: Lesson, con: Db, me: Learner) -> dict:
    with con:
        con.execute("UPDATE users SET last_lesson = ? WHERE id = ?", (lesson.id, me))
    return db.progress(con, me)


@app.delete("/api/progress")
def reset_progress(con: Db, me: Learner) -> dict:
    with con:
        db.reset(con, me)
    return db.progress(con, me)


# ---------- accounts ----------


class Credentials(BaseModel):
    username: str = Field(min_length=3, max_length=30, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=8, max_length=200)


class Password(BaseModel):
    password: str = Field(max_length=200)


_failures: dict[str, list[float]] = defaultdict(list)


def guard(request: Request, username: str) -> str:
    """At most 8 wrong passwords per name and address in 10 minutes. Kept in memory, so per server process."""
    key, now = f"{request.client.host if request.client else ''}|{username.lower()}", time.time()
    for k in [k for k, times in _failures.items() if times[-1] < now - 600]:
        del _failures[k]
    if len([t for t in _failures.get(key, []) if t > now - 600]) >= 8:
        raise HTTPException(429, "Too many attempts. Wait 10 minutes and try again.")
    return key


def profile(con: sqlite3.Connection, user_id: int, username: str | None) -> dict:
    return {"username": username, "progress": db.progress(con, user_id)}


@app.get("/api/me")
def me(con: Db, user: User) -> dict:
    return profile(con, user["id"], user["username"]) if user else {"username": None, "progress": None}


@app.post("/api/signup", status_code=201)
def signup(body: Credentials, request: Request, response: Response, con: Db, user: User) -> dict:
    if user and user["username"]:
        raise HTTPException(409, "Sign out first to create another account.")
    password = db.hash_password(body.password)
    try:
        with con:
            user_id = user["id"] if user else db.new_guest(con)
            con.execute("UPDATE users SET username = ?, password = ? WHERE id = ?", (body.username, password, user_id))
            con.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            token = db.new_session(con, user_id)
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That username is taken. Choose another one.") from None
    set_cookie(request, response, token)
    return profile(con, user_id, body.username)


@app.post("/api/login")
def login(body: Credentials, request: Request, response: Response, con: Db, user: User) -> dict:
    key = guard(request, body.username)
    found = con.execute("SELECT * FROM users WHERE username = ?", (body.username,)).fetchone()
    if not db.check_password(body.password, found["password"] if found else None):
        _failures[key].append(time.time())
        raise HTTPException(401, "The username or password is wrong.")
    _failures.pop(key, None)
    with con:
        if user and not user["username"]:
            db.merge_guest(con, user["id"], found["id"])
        elif old := request.cookies.get(COOKIE):
            db.end_session(con, old)
        token = db.new_session(con, found["id"])
    set_cookie(request, response, token)
    return profile(con, found["id"], found["username"])


@app.post("/api/logout", status_code=204)
def logout(request: Request, response: Response, con: Db) -> None:
    if token := request.cookies.get(COOKIE):
        with con:
            db.end_session(con, token)
    response.delete_cookie(COOKIE)


@app.post("/api/account/delete", status_code=204)
def delete_account(body: Password, request: Request, response: Response, con: Db, user: User) -> None:
    if not user or not user["username"]:
        raise HTTPException(401, "Sign in first.")
    key = guard(request, user["username"])
    if not db.check_password(body.password, user["password"]):
        _failures[key].append(time.time())
        raise HTTPException(403, "The password is wrong.")
    with con:
        con.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    response.delete_cookie(COOKIE)


@app.get("/api/health")
def health(con: Db) -> dict:
    con.execute("SELECT 1 FROM users LIMIT 1")
    return {"status": "ok", "lessons": len(content.LESSONS)}


# Last, so that it does not hide the API routes above.
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="site")
