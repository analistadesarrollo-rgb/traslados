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
                    sh 'chmod 777 . && rm -f .env && cp "$ENV_FILE" .env'
                }
            }
        }

        stage('Docker Compose Down') {
            steps {
                sh '''
                    docker compose down --remove-orphans || true
                    docker stop -t 15 transfer-bot transfer-bot-nginx superflex-servired superflex-multired 2>/dev/null || true
                    docker rm -f transfer-bot transfer-bot-nginx superflex-servired superflex-multired 2>/dev/null || true
                '''
            }
        }

        stage('Build & Start') {
            steps {
                sh 'mkdir -p "$TRANSFER_BOT_DATA_DIR" "$TRANSFER_BOT_DATA_DIR/superflex-servired" "$TRANSFER_BOT_DATA_DIR/superflex-multired" "$TRANSFER_BOT_LOGS_DIR" "$TRANSFER_BOT_SCREENSHOTS_DIR" && docker compose up -d --build'
            }
        }

        stage('Verify') {
            steps {
                sh 'sleep 15 && docker compose exec -T app curl -sf http://localhost:3000/api/health || (docker compose logs --tail=30 && exit 1)'
            }
        }
    }

    post {
        failure {
            sh 'docker compose logs --tail=50 || true'
        }
    }
}
