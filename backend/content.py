"""Reads the course from content/*.md.

A file is one module:   # Title | short description
Then its lessons:       ## id | Title | minutes
Each lesson has text, then :::commands (command | explanation) and :::quiz
(? question, + right answer, - wrong answers, ! explanation).
"""

import random
import re
from dataclasses import dataclass, field
from pathlib import Path

FOLDER = Path(__file__).parent / "content"


@dataclass
class Question:
    id: str
    text: str
    options: list[str] = field(default_factory=list)
    answer: int = 0
    why: str = ""

    def public(self) -> dict:
        """What the browser may see before answering."""
        return {"id": self.id, "q": self.text, "options": self.options}


@dataclass
class Lesson:
    id: str
    title: str
    minutes: int
    module: str
    body: str
    commands: list[tuple[str, str]]
    quiz: list[Question]


@dataclass
class Module:
    id: str
    title: str
    blurb: str
    lessons: list[Lesson]


def parse_quiz(lesson_id: str, text: str) -> list[Question]:
    questions: list[Question] = []
    for line in text.strip().splitlines():
        mark, value = line[:1], line[2:].strip()
        if mark == "?":
            questions.append(Question(f"{lesson_id}.{len(questions)}", value))
        elif mark == "+":
            questions[-1].options.insert(0, value)
        elif mark == "-":
            questions[-1].options.append(value)
        elif mark == "!":
            questions[-1].why = value
    for q in questions:
        # The files list the right answer first. Shuffle, the same way on every start,
        # so that the order sent to the browser gives nothing away.
        right = q.options[0]
        random.Random(q.text).shuffle(q.options)
        q.answer = q.options.index(right)
    return questions


def parse_module(path: Path) -> Module:
    head, *parts = re.split(r"^## (?=[a-z0-9-]+ \| )", path.read_text(encoding="utf-8"), flags=re.M)
    title, blurb = head.strip().removeprefix("# ").split(" | ")
    module = Module(path.stem.split("-", 1)[1], title, blurb, [])
    for part in parts:
        first, rest = part.split("\n", 1)
        lesson_id, name, minutes = first.strip().split(" | ")
        body, commands, quiz = re.split(r"^:::(?:commands|quiz)\n", rest, flags=re.M)
        pairs = [tuple(line.rsplit(" | ", 1)) for line in commands.strip().splitlines()]
        module.lessons.append(
            Lesson(lesson_id, name, int(minutes), module.id, body.strip(), pairs, parse_quiz(lesson_id, quiz))
        )
    return module


MODULES = [parse_module(p) for p in sorted(FOLDER.glob("*.md"))]
LESSONS = {lesson.id: lesson for module in MODULES for lesson in module.lessons}
QUESTIONS = {q.id: q for lesson in LESSONS.values() for q in lesson.quiz}
MODULE_TITLES = {m.id: m.title for m in MODULES}


def search(text: str, limit: int = 10) -> list[Lesson]:
    """Lessons that contain every word. Matches in the title come first."""
    words = text.lower().split()
    if not words:
        return []
    found = []
    for lesson in LESSONS.values():
        title = lesson.title.lower()
        everything = " ".join([title, lesson.body, *(" ".join(c) for c in lesson.commands)]).lower()
        if all(w in title for w in words):
            found.append((0, lesson))
        elif all(w in everything for w in words):
            found.append((1, lesson))
    return [lesson for _, lesson in sorted(found, key=lambda x: x[0])][:limit]


def exam_questions(per_module: int = 2) -> list[Question]:
    picked = [q for m in MODULES for q in random.sample([q for x in m.lessons for q in x.quiz], per_module)]
    random.shuffle(picked)
    return picked
