# PROJECT_MAP.md — Bot Operativo

Índice técnico del proyecto. Úsalo como punto de partida antes de explorar el código. No sustituye al código real: verifica la implementación cuando necesites detalle.

## 1. Identidad

- **Nombre:** `whatsapp-transfer-bot` (marca: **Bot Operativo**).
- **Objetivo:** automatizar por WhatsApp tres operaciones + panel administrativo:
  1. **Traslados de colocadores** en BusinessNET (cerrar turno origen y crear turno destino, con verificación de consistencia).
  2. **Asignación de papelería** en SuperFlex Admin (SERVIRED / MULTIRED).
  3. **Restablecimiento de contraseñas** en SuperFlex Security.
  4. **Programación** de traslados futuros, **alertas** de inventario de papelería y creación/aprobación diaria de **Rifas y Tómbolas** con calendario de festivos de Colombia (`Loterías Rifas y Tómbolas`).
- **Entry point:** `src/index.js`.

## 2. Stack y versiones

- **Runtime:** Node.js `>= 22.5` (usa el módulo nativo `node:sqlite`). CommonJS, sin build, sin TypeScript.
- **Dependencias** (`package.json`): `express ^5.2.1`, `puppeteer ^24.38.0`, `whatsapp-web.js ^1.34.7`, `qrcode ^1.5.4`, `async-mutex ^0.5.0`, `dotenv ^17.4.2`.
- **Almacenamiento:** SQLite embebido (`node:sqlite`), WAL.
- **Infra:** Docker (`node:22-slim` + Chromium), Nginx, Jenkins.
- **Tests:** runner nativo `node:test`.

## 3. Arquitectura

Una app Node con modos seleccionables por flag (`--web`, `--worker`, `--whatsapp`; sin flags arranca los tres):

```
WhatsApp ─► whatsapp/handlers ─► TransferService/Papeleria/PasswordReset
                                        │
                                        ▼
                              SQLite (job_queue / *_requests)
                                        │
                          ┌─────────────┴─────────────┐
                          ▼                           ▼
                    queue/worker                scheduler
                          │
                          ▼
                automation (Puppeteer BusinessNET)

App principal ──HTTP──► superflexClient ──► superflex-servired / superflex-multired
                                           (workerServer + tray jar, MAC fija)
```

- **Web/Admin:** Express 5, vistas HTML embebidas server-side + API REST. Autenticación por cookie firmada HMAC-SHA256 (`tb_session`) o Basic Auth.
- **WhatsApp:** `whatsapp-web.js` con `LocalAuth` (sesión persistente en `data/wa-session`).
- **Cola:** `job_queue` en SQLite; lock atómico por documento; lease/expiración; idempotencia por `message_id`.
- **SuperFlex:** dos contenedores aislados por empresa con MAC fija; se comunican con la app por `x-internal-token`.

## 4. Estructura de carpetas

```
src/
├── index.js                 # entrada; modos web/worker/whatsapp; arranque y shutdown
├── app.js                   # Express app, sesiones, CSRF, rutas de páginas, estáticos
├── config/
│   ├── index.js             # lectura central de variables de entorno
│   ├── selectors.js         # selectores BusinessNET (JSF/PrimeFaces)
│   ├── cashClosingSelectors.js # selectores BusinessNET Cierre caja diaria zona
│   ├── superflexSelectors.js
│   ├── superflexSecuritySelectors.js
│   ├── superflexRaffleSelectors.js
│   └── superflexPosSelectors.js
├── database/                # index (conexión), migrations, migrate, repository
├── auth/index.js            # sesiones HMAC, scrypt, usuarios
├── services/                # lógica de negocio (ver §6)
├── queue/                   # index (helpers), worker (bucle de procesamiento)
├── scheduler/index.js       # despacho de traslados programados
├── automation/              # Puppeteer BusinessNET: browser, session, shifts, errors, credentials
├── superflex/               # workerServer, browser, session, assignment, passwordReset, trayClient, helpers
├── whatsapp/                # client (conexión/QR), handlers (enrutado de comandos)
├── routes/api.js            # endpoints REST
├── controllers/             # dashboard, users, schedules, superflex
├── views/index.js           # HTML del panel (embebido)
└── logger/index.js          # logger JSON (consola + archivo + BD, redacción de secretos)
public/                      # picker.js / picker.css
config/nginx.conf            # reverse proxy
tests/                       # node:test + tests/mock/*.html
data/ logs/ screenshots/     # runtime (gitignored)
superflex/                   # entrypoint.sh + tray-launcher (Java)
```

## 5. Archivos clave y responsabilidad

| Ruta | Responsabilidad |
|---|---|
| `src/index.js` | Orquesta modos, migraciones, mantenimiento, señales de apagado. |
| `src/app.js` | Express, cookies seguras, rate limit login, CSRF Origin/Referer, rutas de páginas. |
| `src/config/index.js` | Config central desde `process.env` (defaults incluidos). |
| `src/database/migrations.js` | Esquema versionado (v1–v13). |
| `src/database/repository.js` | Toda la capa SQL (cola, solicitudes, usuarios, schedules, alertas, cierre de cajas). |
| `src/services/transferService.js` | Parsea/valida `TRASLADO`, registra, encola, respuestas. |
| `src/services/validation.js` | Parser y validación de comandos de traslado. |
| `src/services/papeleriaService.js` | Orquesta asignación de papelería + alertas. |
| `src/services/papeleriaValidation.js` | Parser de `ASIGNAR PAPELERIA`. |
| `src/services/passwordResetService.js` | Orquesta `REINICIAR USUARIO` (valida bloqueos activos de CARTERA antes de ejecutar). |
| `src/services/passwordResetValidation.js` | Parser de reinicio de contraseña. |
| `src/services/carteraService.js` | Bloqueo/desbloqueo de usuarios en SuperFlex Security por empresa (`SERVIRED`/`MULTIRED`), control anti-duplicados e historial persistente. |
| `src/services/carteraOracleClient.js` | Cliente Oracle 11g (modo Thick con Instant Client 19.23) que consulta usuarios en `ESTADO = 'B'` desde BusinessNET (`39627` MULTIRED, `39628` SERVIRED). |
| `src/services/carteraSyncService.js` | Sincronización automática Oracle BNET → SuperFlex Security (bloquea nuevos `ESTADO = 'B'`, desbloquea al salir de `B`, respeta límites y cooldown). |
| `src/services/carteraScheduler.js` | Planificador periódico de sincronización automática CARTERA. |
| `src/services/posResourceService.js` | Orquesta cambios Módem/Radio en Recursos POS (solo etiquetas `TI`). |
| `src/services/posResourceValidation.js` | Parser, validación `\bTI\b` + empresa única y cálculo de URL con puerto. |
| `src/services/raffleService.js` | Orquesta rifas diarias/festivos en SuperFlex. |
| `src/services/raffleScheduler.js` | Planificador diario automático de rifas (`05:00` COT). |
| `src/services/cashClosingService.js` | Orquesta cierre/apertura diaria de cajas en BusinessNET, captura y correo. |
| `src/services/cashClosingScheduler.js` | Planificador diario automático de cierre de cajas (`06:30` COT). |
| `src/services/cashClosingEmailClient.js` | Envío del reporte HTML con captura inline vía Google Apps Script. |
| `src/services/waOutageRecoveryService.js` | Detecta mensajes WhatsApp no atendidos durante caídas del servicio y notifica al reconectarse. |
| `src/automation/cashClosing.js` | Automatización Puppeteer en BusinessNET (`Cierre caja diaria zona`). |
| `src/services/superflexClient.js` | Cliente HTTP a workers SuperFlex (`/assign`, `/reset-password`, `/raffle/create-and-approve`, `/pos-resource/change`, `/mac`). |
| `src/services/superflexMutex.js` | Mutex por empresa (serializa operaciones). |
| `src/services/paperAlertService.js` | Alertas LOW/EXHAUSTED de inventario por WhatsApp. |
| `src/services/scheduleService.js` | Reglas de programaciones (validación/CRUD). |
| `src/queue/worker.js` | Procesa la cola (concurrencia real = 1). |
| `src/scheduler/index.js` | Despacha programaciones vencidas y sincroniza estados. |
| `src/automation/index.js` | Orquesta el traslado completo en BusinessNET. |
| `src/automation/shifts.js` | Buscar/cerrar/crear/verificar turnos. |
| `src/superflex/workerServer.js` | HTTP interno por empresa (`health`, `mac`, `assign`, `reset-password`, `raffle`, `pos-resource`). |
| `src/superflex/entrypoint.sh` | Arranca tray Java headless + worker Node. |
| `src/whatsapp/handlers.js` | Enruta mensajes: papelería, reset, traslado; filtra autorizados. |
| `src/whatsapp/client.js` | Conexión WhatsApp, QR, envío. |
| `src/routes/api.js` | API REST + health + auth. |
| `src/views/index.js` | Render HTML del panel admin. |
| `src/logger/index.js` | Logs JSON, rotación/limpieza y redacción de secretos. |

## 6. Módulos y funcionalidades

- **Traslados (BusinessNET):** login → buscar documento → validar exactamente 1 turno activo → cerrar/editar → crear turno destino → re-verificar sucursal destino. Falla → `FAILED`/`CONSISTENCY`.
- **Programaciones:** tabla `schedules`; el scheduler encola y sincroniza; estados `SCHEDULED/QUEUED/PROCESSING/SUCCESS/FAILED/CANCELLED`.
- **Papelería:** comandos `ASIGNAR PAPELERIA <DOC>`; empresa por etiqueta/contacto; cantidad configurable; alertas de inventario (`LOW_INVENTORY` <= 20 rollos, `EXHAUSTED` = 0).
- **Reset de contraseña:** comando `REINICIAR USUARIO <DOC>` en SuperFlex Security.
- **Recursos POS (Módem / Radio / Operadores):** comandos `cambio a modem / radio <POS_ID>` (ajusta `MF-URL-PRINCIPAL` con/sin `:44332` SERVIRED o `:44330` MULTIRED) y `cambio a claro / movistar / tigo <POS_ID>` (ajusta `MF-URL-PRINCIPAL` y `MF-URL-SECUNDARIA` con la IP y puertos de Jamundí/SERVIRED o Yumbo/MULTIRED) vía WhatsApp, habilitados únicamente para números autorizados con token `\bTI\b` y empresa única en su etiqueta; incluye doble guardado y verificación posterior.
- **Panel admin:** dashboard, historial/detalle, números autorizados, usuarios (roles `admin`, `scheduler`, `cartera`), programaciones, SuperFlex (MACs, historial papelería/resets/alertas), Cartera Oracle BNET (`/cartera`, roles `cartera` y `admin`).
- **Seguridad:** roles `admin`/`scheduler`/`cartera`; contraseñas `scrypt`+salt; `token_version` invalida sesiones; rate limit y CSRF.
- **Resiliencia:** caché de idempotencia (10 min) por `messageId`, timeout por job, recuperación de solicitudes huérfanas al arrancar, rotación de logs (30 días), limpieza de screenshots.

## 7. Frontend ↔ Backend ↔ APIs

- El frontend es HTML/CSS/JS embebido (`src/views/index.js`) servido por Express; `public/picker.js` para selección de fecha/hora.
- Páginas: `/`, `/dashboard`, `/history`, `/history/:id`, `/numbers`, `/users`, `/superflex`, `/rifas-loterias`, `/cierre-cajas`, `/cartera`, `/schedules`, `/schedules/new`, `/login`, `/logout`.
- API REST (`/api`): `me`, `dashboard`, `history`, `history/:id`, `qr`, `allowed-numbers` (CRUD), `users` (CRUD), `superflex/macs`, `papeleria`, `password-resets`, `paper-alerts`, `pos-resources`, `raffles/lotteries`, `raffles/settings`, `raffles/executions`, `raffles/execute`, `cash-closing/settings`, `cash-closing/executions`, `cash-closing/execute`, `cartera/blocks`, `cartera/history`, `cartera/block`, `cartera/blocks/:id/unblock`, `schedules` (CRUD + cancel), `health` (público).
- Autenticación API: cookie de sesión o Basic Auth; mutaciones `/api/*` validan Origin/Referer.

## 8. Base de datos (SQLite) — entidades principales

- `schema_migrations` — control de versiones.
- `transfer_requests` — solicitudes de traslado (idempotencia por `message_id`, estados, origen/usuario, `schedule_id`).
- `job_queue` — cola (PENDING/PROCESSING/DONE/FAILED, lease, lock por documento).
- `activity_logs` — auditoría.
- `allowed_numbers` — teléfonos autorizados.
- `users` — cuentas del panel (roles, hash+salt, `token_version`).
- `schedules` / `schedule_audit` — programaciones y su auditoría.
- `papeleria_requests` — asignaciones de papelería.
- `password_reset_requests` — reinicios de contraseña.
- `paper_inventory_alert_state` / `paper_inventory_alert_logs` — estado e historial de alertas de inventario.
- `raffle_lottery_config` / `raffle_executions` — configuración de loterías por día/festivo y registro de creación/aprobación de rifas en SuperFlex.
- `app_settings` — parámetros globales del panel (ej. activar/desactivar ejecución automática diaria de rifas `raffle_auto_enabled`, cierre de cajas `cash_closing_auto_enabled`).
- `cash_closing_executions` — trazabilidad diaria del cierre del día anterior, apertura del día actual, captura PNG y envío de correo.
- `wa_outage_notifications` — registro persistente e idempotente de contactos WhatsApp pendientes de aviso tras caídas del bot.
- `pos_resource_requests` — trazabilidad de cambios Módem/Radio en `MF-URL-PRINCIPAL` por Punto de Venta.
- `cartera_user_blocks` / `cartera_operation_logs` — bloqueos activos e historial completo de bloqueos/desbloqueos realizados por el módulo CARTERA en SuperFlex Security (índice único parcial por `document + company` activo).

Sin credenciales en la BD; datos sensibles solo vía entorno.

## 9. Integraciones / servicios externos

- **BusinessNET** (JSF + PrimeFaces) vía Puppeteer; selectores en `src/config/selectors.js`.
- **SuperFlex Admin** y **SuperFlex Security** vía Puppeteer en contenedores `superflex-servired` / `superflex-multired`.
- **superflex-tray-icon.jar** (Java, servidor local `/estado`, `/mac`) iniciado por `entrypoint.sh`.
- **WhatsApp** (`whatsapp-web.js`).
- **Nginx** como reverse proxy a `transfer-bot:3000` en red Docker externa `red-gane-int`.
- **Jenkins** para CI/CD (tests unitarios + deploy + health checks).

## 10. Variables de entorno (solo nombres)

`PORT`, `NODE_ENV`, `WEB_SYSTEM_URL`, `WEB_SYSTEM_USER`, `WEB_SYSTEM_PASSWORD`, `WEB_SYSTEM_PASSWORDS`, `DB_FILE`, `WA_SESSION_DIR`, `WA_MEDIA_DIR`, `WA_QR_TIMEOUT_MS`, `ALLOWED_PHONE_NUMBERS`, `CHROME_PATH`, `AUTOMATION_HEADLESS`, `AUTOMATION_DEBUG_SCREENSHOTS`, `WA_BROWSER_PATH`, `WORKER_CONCURRENCY`, `QUEUE_POLL_INTERVAL_MS`, `JOB_LEASE_MS`, `SCHEDULER_ENABLED`, `SCHEDULER_POLL_INTERVAL_MS`, `SCHEDULER_BATCH_SIZE`, `SCHEDULER_LATE_THRESHOLD_MS`, `APP_TIMEZONE`, `ADMIN_USER`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `SUPERFLEX_INTERNAL_TOKEN`, `LOG_LEVEL`, `LOG_DIR`, `AUTOMATION_TIMEOUT_MS`, `SUPERFLEX_URL`, `SUPERFLEX_SECURITY_URL`, `SUPERFLEX_TRAY_HTTPS`, `SUPERFLEX_TRAY_PORT`, `SUPERFLEX_REQUEST_TIMEOUT_MS`, `SUPERFLEX_JOB_TIMEOUT_MS`, `SUPERFLEX_SERVIRED_URL`, `SUPERFLEX_SERVIRED_USER`, `SUPERFLEX_SERVIRED_PASSWORD`, `SUPERFLEX_SERVIRED_MAC`, `SUPERFLEX_MULTIRED_URL`, `SUPERFLEX_MULTIRED_USER`, `SUPERFLEX_MULTIRED_PASSWORD`, `SUPERFLEX_MULTIRED_MAC`, `SUPERFLEX_ASSIGN_QUANTITY`, `PAPER_ALERTS_ENABLED`, `PAPER_ALERT_RECIPIENTS`, `PAPER_ALERT_COUNTRY_CODE`, `PAPER_ALERT_LOW_THRESHOLD`, `PAPER_ALERT_SEND_DELAY_MS`, `PAPER_ALERT_MAX_RETRIES`, `PAPER_ALERT_RETRY_DELAY_MS`, `SUPERFLEX_TICKETS_PER_ROLL`, `SUPERFLEX_ROLLS_PER_BOX`, `SUPERFLEX_COMPANY`, `SUPERFLEX_WORKER_PORT`, `SUPERFLEX_USER`, `SUPERFLEX_PASSWORD`, `SUPERFLEX_PROFILE_DIR`, `SUPERFLEX_HEADLESS`, `SUPERFLEX_TIMEOUT_MS`, `TRANSFER_BOT_DATA_DIR`, `TRANSFER_BOT_LOGS_DIR`, `TRANSFER_BOT_SCREENSHOTS_DIR`. Plantilla: `.env.example`.

## 11. Comandos

```bash
npm install                     # dependencias
npm run db:init                 # inicializar/migrar SQLite (una vez)
npm start                       # todo (web + worker + whatsapp)
npm run web | npm run worker | npm run whatsapp
npm test                        # todos los tests
npm run test:unit               # unitarios (sin navegador)
npm run test:parser             # parser/validación
node --test tests/automation.integration.test.js   # e2e Puppeteer con mock
docker compose up -d --build    # despliegue
```

No hay build ni linter configurado.

## 12. Restricciones para desarrollo

- **Verificación de turnos innegociable:** exactamente 1 turno activo antes y sucursal destino correcta después; si falla → `CONSISTENCY`.
- **`WORKER_CONCURRENCY` debe ser 1** (una sola sesión de navegador; lock por documento).
- No hardcodear credenciales ni secretos; solo `.env`. Nunca loggear contraseñas/tokens.
- Selectores centralizados: `src/config/selectors.js`, `superflexSelectors.js`, `superflexSecuritySelectors.js`.
- Workers SuperFlex: autenticación `x-internal-token` **fail-closed** (503 si falta token).
- Tests e2e usan `tests/mock/*.html`, nunca sistemas reales.
- Mantener `data/`, `logs/`, `screenshots/`, `.env` fuera de git.
- La capa SQL debe permanecer aislada en `src/database/repository.js` (facilita migrar de motor).
