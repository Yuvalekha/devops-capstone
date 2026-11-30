pipeline {
    agent any

    tools { nodejs 'node20' }   // Manage Jenkins > Tools > NodeJS installations (name: node20)

    environment {
        DOCKERHUB_USER = 'your-dockerhub-username'        // <-- change
        IMAGE_NAME     = 'taskflow'
        IMAGE          = "${DOCKERHUB_USER}/${IMAGE_NAME}"
        APP_HOST       = 'APP_EC2_PUBLIC_OR_PRIVATE_IP'   // <-- change
        APP_USER       = 'ubuntu'
        CONTAINER_NAME = 'taskflow'
    }

    options {
        timestamps()
        buildDiscarder(logRotator(numToKeepStr: '10'))
    }

    triggers { githubPush() }   // fires when the GitHub webhook calls Jenkins

    stages {
        stage('Checkout') {
            steps { checkout scm }
        }

        stage('Install Dependencies') {
            steps { sh 'node --version && npm --version && npm install' }
        }

        stage('Test') {
            steps { sh 'npm test' }
        }

        stage('Docker Build') {
            steps {
                sh """
                  GIT_COMMIT=\$(git rev-parse --short HEAD)
                  BUILD_TIME=\$(date -u +%Y-%m-%dT%H:%M:%SZ)
                  docker build \
                    --build-arg BUILD_NUMBER=${BUILD_NUMBER} \
                    --build-arg GIT_COMMIT=\$GIT_COMMIT \
                    --build-arg BUILD_TIME=\$BUILD_TIME \
                    -t ${IMAGE}:${BUILD_NUMBER} -t ${IMAGE}:latest .
                """
            }
        }

        stage('Push to Docker Hub') {
            steps {
                withCredentials([usernamePassword(credentialsId: 'dockerhub-creds',
                                                  usernameVariable: 'DH_USER', passwordVariable: 'DH_PASS')]) {
                    sh '''
                      echo "$DH_PASS" | docker login -u "$DH_USER" --password-stdin
                      docker push ${IMAGE}:${BUILD_NUMBER}
                      docker push ${IMAGE}:latest
                      docker logout
                    '''
                }
            }
        }

        stage('Deploy to App EC2') {
            steps {
                sshagent(credentials: ['app-ec2-ssh']) {
                    sh """
                      ssh -o StrictHostKeyChecking=no ${APP_USER}@${APP_HOST} '
                        mkdir -p /home/ubuntu/app-logs &&
                        docker pull ${IMAGE}:${BUILD_NUMBER} &&
                        (docker rm -f ${CONTAINER_NAME} || true) &&
                        docker run -d --name ${CONTAINER_NAME} --restart unless-stopped \
                          -p 80:3000 -e ENABLE_CHAOS=true -e IMAGE_TAG=${IMAGE}:${BUILD_NUMBER} \
                          -v /home/ubuntu/app-logs:/app/logs \
                          ${IMAGE}:${BUILD_NUMBER}
                      '
                    """
                }
            }
        }

        stage('Verify Deployment') {
            steps {
                sh """
                  sleep 8
                  curl -fsS http://${APP_HOST}/health
                """
            }
        }
    }

    post {
        success { echo "Deployed ${IMAGE}:${BUILD_NUMBER} to http://${APP_HOST}" }
        failure { echo 'Pipeline failed - check the stage logs above.' }
        always  { sh 'docker image prune -f || true' }
    }
}
