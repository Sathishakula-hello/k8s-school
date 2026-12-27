FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.txt backend/
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend/ backend/
COPY frontend/ frontend/
# Accounts and progress live in /data. Mount a volume there to keep them.
RUN useradd --no-create-home school && mkdir /data && chown school /data
USER school
ENV SCHOOL_DB=/data/school.db
VOLUME /data
# Hosting services say which port to use in PORT.
CMD ["sh", "-c", "exec uvicorn main:app --app-dir backend --host 0.0.0.0 --port ${PORT:-10000}"]
