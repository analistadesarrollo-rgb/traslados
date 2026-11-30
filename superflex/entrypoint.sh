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
while [ "$i" -lt 20 ]; do
  if curl $CURL_FLAGS "${TRAY_SCHEME}://127.0.0.1:${TRAY_PORT}/estado" >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 1
done

MACS=$(curl $CURL_FLAGS "${TRAY_SCHEME}://127.0.0.1:${TRAY_PORT}/mac" 2>/dev/null || echo "[]")
echo "[superflex-entrypoint] Tray listo para ${COMPANY}. MACs reportadas: ${MACS}"

node /app/src/superflex/workerServer.js &
WORKER_PID=$!

wait "$WORKER_PID"
STATUS=$?
cleanup
exit "$STATUS"
