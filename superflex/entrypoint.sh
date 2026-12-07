#!/bin/sh
set -eu

TRAY_PORT="${SUPERFLEX_TRAY_PORT:-9494}"
TRAY_HTTPS="${SUPERFLEX_TRAY_HTTPS:-false}"
COMPANY="${SUPERFLEX_COMPANY:-UNKNOWN}"

if [ "$TRAY_HTTPS" = "true" ] || [ "$TRAY_HTTPS" = "1" ]; then
  TRAY_SCHEME="https"
  CURL_FLAGS="-sfk"
else
  TRAY_SCHEME="http"
  CURL_FLAGS="-sf"
fi

echo "[superflex-entrypoint] Iniciando superflex-tray-icon headless para ${COMPANY} (${TRAY_SCHEME}:${TRAY_PORT})"
java -Djava.awt.headless=true -Xmx256m \
  -cp /app/tray-launcher:/app/superflex-tray-icon.jar \
  TrayServerMain &
TRAY_PID=$!

cleanup() {
  echo "[superflex-entrypoint] Deteniendo procesos..."
  if [ -n "${WORKER_PID:-}" ] && kill -0 "$WORKER_PID" 2>/dev/null; then
    kill -TERM "$WORKER_PID" 2>/dev/null || true
    wait "$WORKER_PID" 2>/dev/null || true
  fi
  if kill -0 "$TRAY_PID" 2>/dev/null; then
    kill -TERM "$TRAY_PID" 2>/dev/null || true
    wait "$TRAY_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM

i=0
TRAY_READY=0
while [ "$i" -lt 20 ]; do
  if ! kill -0 "$TRAY_PID" 2>/dev/null; then
    echo "[superflex-entrypoint] ERROR: superflex-tray-icon terminó prematuramente." >&2
    exit 1
  fi
  if curl $CURL_FLAGS "${TRAY_SCHEME}://127.0.0.1:${TRAY_PORT}/estado" >/dev/null 2>&1; then
    TRAY_READY=1
    break
  fi
  i=$((i + 1))
  sleep 1
done

if [ "$TRAY_READY" -ne 1 ]; then
  echo "[superflex-entrypoint] ERROR: Tray no respondió en 20s para ${COMPANY}; abortando." >&2
  cleanup
  exit 1
fi

MACS=$(curl $CURL_FLAGS "${TRAY_SCHEME}://127.0.0.1:${TRAY_PORT}/mac" 2>/dev/null || echo "[]")
echo "[superflex-entrypoint] Tray listo para ${COMPANY}. MACs reportadas: ${MACS}"

node /app/src/superflex/workerServer.js &
WORKER_PID=$!

while kill -0 "$WORKER_PID" 2>/dev/null && kill -0 "$TRAY_PID" 2>/dev/null; do
  sleep 2
done

STATUS=0
if ! kill -0 "$WORKER_PID" 2>/dev/null; then
  wait "$WORKER_PID" 2>/dev/null || STATUS=$?
  echo "[superflex-entrypoint] Worker Node terminó (código ${STATUS}); deteniendo tray." >&2
else
  echo "[superflex-entrypoint] Tray terminó inesperadamente; deteniendo worker." >&2
  STATUS=1
fi
cleanup
exit "${STATUS:-1}"
