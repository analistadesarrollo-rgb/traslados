pipeline {
    agent any

    options {
        disableConcurrentBuilds()
    }

    environment {
        APP_NAME = 'transfer-bot'
        COMPOSE_PROJECT_NAME = 'botoperativo'
        DOCKER_NETWORK = 'red-gane-int'
        TRANSFER_BOT_DATA_DIR = '/srv/transfer-bot/data'
        TRANSFER_BOT_LOGS_DIR = '/srv/transfer-bot/logs'
        TRANSFER_BOT_SCREENSHOTS_DIR = '/srv/transfer-bot/screenshots'
    }

    stages {
        stage('Copy .env files') {
            steps {
                withCredentials([file(credentialsId: 'ENV_TRANSFER_BOT', variable: 'ENV_FILE')]) {
                    sh 'rm -f .env && cp "$ENV_FILE" .env && chmod 600 .env'
                }
            }
        }

        stage('Build Images') {
            steps {
                sh 'docker compose build'
            }
        }

        stage('Unit Tests') {
            steps {
                sh '''
                    docker compose run --rm --no-deps --entrypoint "" \
                      -e NODE_ENV=test \
                      -e DB_FILE=:memory: \
                      -e WEB_SYSTEM_URL=http://localhost/mock \
                      -e WEB_SYSTEM_USER=test \
                      -e WEB_SYSTEM_PASSWORD=test \
                      -v "$PWD/tests:/app/tests:ro" \
                      app npm run test:unit
                '''
            }
        }

        stage('Backup & Deploy') {
            steps {
                sh '''
                    mkdir -p "$TRANSFER_BOT_DATA_DIR" "$TRANSFER_BOT_DATA_DIR/superflex-servired" "$TRANSFER_BOT_DATA_DIR/superflex-multired" "$TRANSFER_BOT_LOGS_DIR" "$TRANSFER_BOT_SCREENSHOTS_DIR"
                    if [ -f "$TRANSFER_BOT_DATA_DIR/transfer-bot.sqlite" ]; then
                        cp -f "$TRANSFER_BOT_DATA_DIR/transfer-bot.sqlite" "$TRANSFER_BOT_DATA_DIR/transfer-bot.sqlite.pre-deploy.bak" || true
                    fi
                    docker compose up -d --remove-orphans
                '''
            }
        }

        stage('Verify') {
            steps {
                sh '''
                    sleep 15
                    docker compose exec -T app curl -fsS http://localhost:3000/api/health
                    docker compose exec -T superflex-servired curl -fsS http://localhost:3001/health
                    docker compose exec -T superflex-multired curl -fsS http://localhost:3002/health
                    docker compose exec -T nginx nginx -t
                '''
            }
        }
    }

    post {
        failure {
            sh 'docker compose logs --tail=50 || true'
        }
        always {
            sh 'rm -f .env || true'
        }
    }
}
