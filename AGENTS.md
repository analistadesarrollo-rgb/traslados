# AGENTS.md

Bot de WhatsApp (**Bot Operativo**) que automatiza traslados de colocadores en BusinessNET, asignación de papelería en SuperFlex y restablecimiento de contraseñas en SuperFlex Security vía Puppeteer.

## Memoria técnica del proyecto

- Antes de explorar el proyecto, consultar `PROJECT_MAP.md`.
- Usar el mapa como referencia inicial para localizar archivos y comprender la arquitectura.
- No analizar nuevamente información ya documentada y vigente.
- Consultar el código fuente original cuando sea necesario verificar una implementación.
- No asumir que el mapa sustituye al código real.
- Explorar únicamente los archivos relacionados con la solicitud.
- Mantener actualizado `PROJECT_MAP.md` cuando un cambio afecte arquitectura, estructura, módulos, archivos importantes, integraciones o configuraciones.

## Comandos principales

```bash
npm install                 # instalar dependencias
npm run db:init             # inicializar schema SQLite (una vez)
npm start                   # arrancar todo (web + worker + whatsapp)
npm test                    # todos los tests (node --test)
npm run test:unit           # solo unitarios (sin browser)
npm run test:parser         # solo parser/validación
node --test tests/automation.integration.test.js  # e2e con Puppeteer + mock HTML
```

No hay build step. No TypeScript. No linter configurado.

## Requisitos de ejecución

- **Node ≥ 22.5** (usa `node:sqlite` nativo)
- **Chrome o Chromium** instalado (Puppeteer)
- Archivo `.env` con `WEB_SYSTEM_USER`, `WEB_SYSTEM_PASSWORD`, `ADMIN_PASSWORD` configurados
- `npm run db:init` antes del primer arranque

## Arquitectura (4 componentes, una entrada)

`src/index.js` ejecuta uno o más modos con flags (`--web`, `--worker`, `--whatsapp`):

1. **WhatsApp Client** (`whatsapp-web.js`, LocalAuth) → recibe comandos
2. **TransferService** → parsea, valida, encola (idempotente por `message_id`)
3. **Queue + Worker** → SQLite (`tabla job_queue`), lock atómico por documento, lease/expiry
4. **Automation** → Puppeteer contra el sistema web real (login, buscar, editar turno, verificar)

## Regla de negocio crítica

Verificación de turnos innegociable: **antes** de editar debe haber exactamente **1** turno activo; **después** de editar, se verifica que el turno activo tenga la sucursal destino correcta. Si la verificación falla, la transferencia se marca como `FAILED` con error `CONSISTENCY`. Nunca omitir esta verificación.

## Selectores web

Todos los selectores Puppeteer para el sistema web objetivo (BusinessNET / JSF + PrimeFaces) están centralizados en `src/config/selectors.js`. Verificar que coincidan con el estado actual del sistema antes de asumir que la automatización funcionará.

## Notas de testing

- Tests usan `node:test` (runner nativo), sin framework externo.
- Los tests e2e corren contra `tests/mock/web-system.html` (mock local), **no** contra el sistema web real. No necesitan credenciales.
- Si `node --test tests/` falla en Node 24, usar `npm test` (tiene el glob correcto).

## Docker

- Dockerfile usa `node:22-slim` + Chromium. `CHROME_PATH=/usr/bin/chromium`.
- `docker-compose.yml`: App + Nginx en red `red-gane-int` (externa).
- Volumes: `data/` (sesión WhatsApp + SQLite), `logs/`, `screenshots/`.
- Timezone: `America/Bogota`.

## CI/CD

Jenkins pipeline (`Jenkinsfile`): copia `.env` desde credenciales Jenkins, ejecuta `docker compose up -d --build`, verifica health con curl dentro del contenedor.

## Errores comunes

- `AUTOMATION_NOT_CONFIGURED` → selectores faltantes en `src/config/selectors.js` o `WEB_SYSTEM_*` faltante en `.env`
- `LOGIN_FAILED` → el login prueba `WEB_SYSTEM_PASSWORD` y luego las alternativas de `WEB_SYSTEM_PASSWORDS` (por defecto las contraseñas de rotación conocidas). Las contraseñas nunca se escriben en los logs.
- QR necesario solo en la primera conexión de WhatsApp (se persiste en `data/wa-session`)
- `ALLOWED_PHONE_NUMBERS` vacío = todos los números permitidos
- `WORKER_CONCURRENCY` debe mantenerse en 1 (supuesto de lock por documento)

## Autenticación del panel admin

- Login con cookie firmada HMAC-SHA256 (`HttpOnly`, `SameSite=Strict`, 24h, `Secure` condicional). El token incluye `iat` y `tv` (`token_version`), revalidándose contra la BD en cada petición; `/logout` y cambios de contraseña/rol/estado invalidan sesiones previas.
- Rate limit en `POST /login` (deshabilitado en `NODE_ENV=test`) y validación CSRF por `Origin`/`Referer` en mutaciones `/api/*`.
- Administrador principal desde `.env`: `ADMIN_USER` / `ADMIN_PASSWORD` (no vive en la tabla `users`, no se puede deshabilitar). `SESSION_SECRET` y `SUPERFLEX_INTERNAL_TOKEN` pueden configurarse explícitamente o derivarse por SHA-256 desde `ADMIN_PASSWORD`.
- Usuarios adicionales en la tabla `users`, con roles `admin` y `scheduler`. Contraseñas con `scrypt` (`N=32768,r=8,p=1`, compatible con hashes legacy `N=16384`) + salt (`node:crypto`), nunca en texto plano.
- `/api/health` no requiere autenticación. El resto de `/api/*` acepta cookie o Basic Auth.

## SuperFlex (Papelería y Restablecimiento) y Resiliencia

- Dos workers aislados por MAC fija (`superflex-servired` `02:42:ac:19:01:01`, `superflex-multired` `02:42:ac:19:02:02`) autenticados por `x-internal-token` fail-closed (HTTP 503 si no hay token configurado).
- Mutex por empresa (`src/services/superflexMutex.js`), timeout interno en `workerServer` (`SUPERFLEX_JOB_TIMEOUT_MS`), caché de idempotencia de 10m por `messageId` y recuperación de solicitudes huérfanas al arrancar el worker.
- Rotación diaria de logs con limpieza automática a 30 días y redacción automática de secretos (`password`, `token`, `cookie`, etc.).

## Pruebas unitarias actualizadas

- `npm run test:unit` incluye parser, validación, idempotencia, turnos, cola, `worker.test.js`, usuarios, programaciones, vistas, credenciales, números autorizados, SuperFlex (papelería, API, cliente y restablecimiento), alertas, `handlers.test.js` y `security-hardening.test.js`.
- Migración v7 agrega `users.token_version` e índices de rendimiento e integridad en BD.

## Comando de despliegue

```bash
docker compose up -d --build
```
