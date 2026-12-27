# Kube School

A website for learning Kubernetes from the first container to production, with Docker and Helm: 52 lessons, 177 quiz questions, a practice exam, a command reference and 33 labs in a simulated terminal.

## Start

```powershell
.\start.ps1        # http://127.0.0.1:8300
.\start.ps1 -Dev   # also restarts when backend code or a lesson changes
```

It needs Python 3.12. The first start installs the packages.

## How it works

FastAPI in `backend` serves the API and the website in `frontend` (plain HTML, CSS and JavaScript, no build step). Data is in SQLite, in `backend/data/school.db`.

| Path | What it is |
|---|---|
| `backend/main.py` | The API: course, search, quizzes, exam, progress, accounts. Try it at `/docs` |
| `backend/content.py` | Reads the lessons |
| `backend/content/*.md` | Lessons, commands and quiz questions. Edit these |
| `backend/db.py` | Tables, passwords, sessions and progress |
| `frontend/js/labs.js` | Labs: starting state, tasks, hints, solutions and checks |
| `frontend/js/sim-*.js` | The simulated cluster, kubectl, docker, helm, kind and kubeadm |
| `frontend/js/diagrams.js` | Diagrams, placed in a lesson with `[[name]]` |

- **Quizzes and the exam are graded on the server.** The browser gets an answer only after a choice is made.
- **Labs run in the browser**, on a simulated cluster. The server only stores which tasks are solved, and trusts the browser for that.
- **Progress works without an account.** A guest gets a session cookie. Creating an account keeps that progress and makes it available on other devices.
- Passwords are hashed with scrypt, and session tokens are stored only as hashes. There is no password reset, because the app sends no email.

Lesson format: `## id | Title | minutes`, the text, then `:::commands` (`command | explanation`) and `:::quiz` (`?` question, `+` right answer, `-` wrong answers, `!` explanation). Answers are shuffled.

## Check

```powershell
cd backend
.venv\Scripts\python -m pytest -q
node ..\frontend\test-labs.js      # plays every lab with its own solution (needs Node)
```

## Host it

The `Dockerfile` builds one web service.

```
docker build -t kube-school .
docker run -p 8300:10000 -v kube-school-data:/data kube-school
```

Accounts and progress are in `/data`, so **mount a persistent disk there**. Without one, for example on Render's free plan, they are lost at each deploy or restart. Use HTTPS, which hosting services normally provide.
