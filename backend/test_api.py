"""Run from the backend folder: .venv\\Scripts\\python -m pytest -q"""

import pytest
from fastapi.testclient import TestClient

import content
import main

ACCOUNT = {"username": "Asha", "password": "correct-horse"}


@pytest.fixture
def new_client(tmp_path, monkeypatch):
    """Makes browsers that share one fresh database."""
    monkeypatch.setenv("SCHOOL_DB", str(tmp_path / "test.db"))
    main._failures.clear()
    opened = []

    def make() -> TestClient:
        client = TestClient(main.app)
        client.__enter__()
        opened.append(client)
        return client

    yield make
    for client in opened:
        client.__exit__(None, None, None)


@pytest.fixture
def client(new_client):
    return new_client()


def right_answers(lesson: str) -> dict:
    return {q.id: q.answer for q in content.LESSONS[lesson].quiz}


def test_course_content_is_complete():
    assert len(content.LESSONS) == sum(len(m.lessons) for m in content.MODULES) == 52
    for lesson in content.LESSONS.values():
        assert len(lesson.quiz) >= 3 and len(lesson.commands) >= 2 and lesson.body, lesson.id
        assert all(len(pair) == 2 for pair in lesson.commands), lesson.id
        for q in lesson.quiz:
            assert len(set(q.options)) == 4 and q.why, q.id


def test_right_answers_are_spread_over_all_positions():
    counts = [sum(q.answer == i for q in content.QUESTIONS.values()) for i in range(4)]
    assert min(counts) > len(content.QUESTIONS) * 0.15


def test_lesson_does_not_reveal_answers(client):
    quiz = client.get("/api/lessons/pods").json()["quiz"]
    assert quiz and all(set(q) == {"id", "q", "options"} for q in quiz)
    assert all(set(q) == {"id", "q", "options"} for q in client.get("/api/exam").json())


def test_unknown_lesson_and_question(client):
    assert client.get("/api/lessons/nope").status_code == 404
    assert client.post("/api/quiz/check", json={"question": "pods.99", "choice": 0}).status_code == 404


def test_check_one_question(client):
    q = content.LESSONS["pods"].quiz[0]
    good = client.post("/api/quiz/check", json={"question": q.id, "choice": q.answer}).json()
    bad = client.post("/api/quiz/check", json={"question": q.id, "choice": (q.answer + 1) % 4}).json()
    assert good["correct"] and not bad["correct"] and bad["answer"] == q.answer and bad["why"]


def test_passing_a_quiz_completes_the_lesson_and_keeps_the_best_score(client):
    answers = right_answers("pods")
    result = client.post("/api/lessons/pods/quiz", json={"answers": answers}).json()
    assert result["percent"] == 100 and result["progress"]["done"] == {"pods": 1}
    worse = client.post("/api/lessons/pods/quiz", json={"answers": {}}).json()
    assert worse["percent"] == 0 and len(worse["review"]) == len(answers)
    assert worse["progress"]["quiz"] == {"pods": 100} and worse["progress"]["done"] == {"pods": 1}


def test_failing_a_quiz_does_not_complete_the_lesson(client):
    result = client.post("/api/lessons/pods/quiz", json={"answers": {}}).json()
    assert not result["passed"] and result["progress"]["done"] == {}


def test_exam(client):
    questions = client.get("/api/exam").json()
    assert len(questions) == 24
    answers = {q["id"]: content.QUESTIONS[q["id"]].answer for q in questions}
    result = client.post("/api/exam", json={"answers": answers}).json()
    assert result["percent"] == 100 and all(score == [2, 2] for score in result["modules"].values())
    assert result["progress"]["exams"][0]["score"] == 24
    assert client.post("/api/exam", json={"answers": {"pods.0": 1}}).status_code == 422


def test_guest_progress_is_saved_and_separate(new_client):
    a, b = new_client(), new_client()
    assert a.get("/api/me").json() == {"username": None, "progress": None}
    a.put("/api/lessons/pods/done", json={"done": True})
    a.put("/api/lessons/services/lab", json={"tasks": [0, 1]})
    a.put("/api/lessons/services/lab", json={"tasks": [1, 2]})
    a.put("/api/lessons/services/opened")
    saved = a.get("/api/me").json()["progress"]
    assert saved["done"] == {"pods": 1} and saved["lab"] == {"services": [0, 1, 2]} and saved["last"] == "services"
    assert b.get("/api/me").json()["progress"] is None
    assert a.put("/api/lessons/pods/done", json={"done": False}).json()["done"] == {}


def test_signup_keeps_guest_progress_and_works_on_another_device(new_client):
    a, b = new_client(), new_client()
    a.put("/api/lessons/pods/done", json={"done": True})
    assert a.post("/api/signup", json=ACCOUNT).status_code == 201
    b.put("/api/lessons/services/done", json={"done": True})  # as a guest on the second device
    me = b.post("/api/login", json=ACCOUNT).json()
    assert me["username"] == "Asha" and me["progress"]["done"] == {"pods": 1, "services": 1}
    assert a.get("/api/me").json()["progress"]["done"] == {"pods": 1, "services": 1}


def test_account_rules(new_client):
    a, b = new_client(), new_client()
    a.post("/api/signup", json=ACCOUNT)
    assert b.post("/api/signup", json={**ACCOUNT, "username": "asha"}).status_code == 409
    assert b.post("/api/signup", json={"username": "x", "password": "short"}).status_code == 422
    assert b.post("/api/login", json={**ACCOUNT, "password": "wrong-password"}).status_code == 401
    assert b.post("/api/login", json={**ACCOUNT, "username": "nobody"}).status_code == 401


def test_repeated_wrong_passwords_are_blocked(new_client):
    a, b = new_client(), new_client()
    a.post("/api/signup", json=ACCOUNT)
    codes = [b.post("/api/login", json={**ACCOUNT, "password": "wrong-password"}).status_code for _ in range(9)]
    assert codes == [401] * 8 + [429]


def test_logout_and_session_cookie(new_client):
    a = new_client()
    cookie = a.post("/api/signup", json=ACCOUNT).headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    token = a.cookies[main.COOKIE]
    assert a.post("/api/logout").status_code == 204
    stolen = new_client()
    stolen.cookies.set(main.COOKIE, token)
    assert stolen.get("/api/me").json()["username"] is None


def test_delete_account_needs_the_password(client):
    client.post("/api/signup", json=ACCOUNT)
    assert client.post("/api/account/delete", json={"password": "wrong-password"}).status_code == 403
    assert client.post("/api/account/delete", json={"password": ACCOUNT["password"]}).status_code == 204
    assert client.post("/api/login", json=ACCOUNT).status_code == 401


def test_reset_progress(client):
    client.post("/api/lessons/pods/quiz", json={"answers": right_answers("pods")})
    assert client.delete("/api/progress").json() == {"done": {}, "quiz": {}, "lab": {}, "last": None, "exams": []}


def test_search_and_commands(client):
    assert client.get("/api/search", params={"q": "readiness probe"}).json()[0]["id"] == "readiness-probe"
    assert client.get("/api/search", params={"q": " "}).json() == []
    assert len(client.get("/api/commands").json()) == 52


def test_website_is_served_but_not_the_backend(client):
    assert "Kube School" in client.get("/").text
    assert client.get("/js/app.js").status_code == 200
    assert client.get("/../backend/main.py").status_code == 404
    assert client.get("/api/health").json()["status"] == "ok"
