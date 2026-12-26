FROM python:3.13-slim
WORKDIR /app
RUN pip install --no-cache-dir "psycopg[binary]>=3.2,<4"
COPY notifier.py .
USER 1000:1000
ENV PYTHONDONTWRITEBYTECODE=1
CMD ["python", "notifier.py"]
