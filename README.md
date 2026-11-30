# TaskFlow – End-to-End DevOps Pipeline

A small Node.js task-manager web app delivered through a complete CI/CD pipeline:
**GitHub → Jenkins → Docker Hub → AWS EC2 → Prometheus/Grafana**, with cron-based log backups.

## Tech Stack
| Layer | Tools |
|---|---|
| Source control | Git, GitHub |
| CI/CD | Jenkins (on AWS EC2) |
| App | Node.js 20 (no external runtime dependencies) |
| Containerization | Docker, Docker Hub |
| Infrastructure | AWS EC2 (Ubuntu 22.04) |
| Monitoring | Prometheus, Grafana, Node Exporter, cAdvisor |
| Automation | Bash scripts + cron |

## Project Structure
```
├── app.js / server.js     # application (HTTP API + web UI + /health + /metrics)
├── public/index.html      # front-end
├── test/app.test.js       # automated tests (node:test)
├── Dockerfile             # container image
├── Jenkinsfile            # CI/CD pipeline definition
├── docs/SETUP_GUIDE.md    # end-to-end setup instructions
├── scripts/               # backup.sh, cleanup_logs.sh, crontab.txt
└── monitoring/            # prometheus.yml + docker-compose files
```

## Full Setup Guide
See [`docs/SETUP_GUIDE.md`](docs/SETUP_GUIDE.md) for the step-by-step process: GitHub, Docker Hub, AWS EC2, Jenkins, webhook, Prometheus/Grafana and cron.

## Run Locally
```bash
npm install
npm test                   # 12 automated tests
npm start                  # http://localhost:3000
```

## Run with Docker
```bash
docker build -t taskflow .
docker run -d --name taskflow -p 3000:3000 taskflow
curl http://localhost:3000/health
```

## Features
**Tasks tab** - simple task manager (add, complete, delete).

**DevOps Dashboard tab** - live view of the delivery pipeline and the server:
- **Pipeline view** of the stages that produced the running build
- **Build & deployment info**: version, Jenkins build number, Git commit, build time, Docker image tag, container host, start time
- **Health & traffic**: liveness status, uptime, request count, 5xx errors, average latency
- **Live host resources**: CPU, memory and disk meters with sparklines and the 80% alert threshold
- **Deployment history**: every container start is recorded (build, commit, host) on the persistent log volume
- **Log viewer**: last lines of today's application log
- **Chaos & load testing** (only when `ENABLE_CHAOS=true`): CPU stress (30 s), simulated 5xx errors, container crash

## Endpoints
| Method | Path | Description |
|---|---|---|
| GET | `/` | Web UI |
| GET/POST | `/api/tasks` | List / create tasks |
| PATCH/DELETE | `/api/tasks/:id` | Toggle / delete a task |
| GET | `/health` | Liveness probe (used by Docker HEALTHCHECK) |
| GET | `/ready` | Readiness probe |
| GET | `/metrics` | Prometheus metrics |
| GET | `/api/info` | Version, build, commit, image, host |
| GET | `/api/system` | CPU, memory, disk, load |
| GET | `/api/stats` | Request totals, errors, average latency |
| GET | `/api/deployments` | Deployment history |
| GET | `/api/logs?lines=N` | Recent log lines |
| POST | `/api/chaos/cpu?seconds=N`, `/api/chaos/error`, `/api/chaos/crash` | Demo failure injection (needs `ENABLE_CHAOS=true`) |

> **Security note:** the Jenkinsfile starts the container with `ENABLE_CHAOS=true` so you can demo alerts and restarts.
> These endpoints are unauthenticated - remove `-e ENABLE_CHAOS=true` from the Jenkinsfile (or restrict port 80 to your IP) after your demo.

## Demo Scenarios
1. **Alerting:** click *CPU stress 30s* on the dashboard and watch the Grafana CPU panel cross 80% and your alert fire.
2. **Self-healing:** click *Crash container*; `docker ps` on the App EC2 shows the container restarted (`--restart unless-stopped`).
3. **Release tracking:** push a change; the build number, commit and deployment history update automatically.

## Useful Prometheus Queries
```
app_host_cpu_percent                                   # CPU as seen by the app
rate(http_requests_total[1m])                          # requests per second
rate(http_request_errors_total[5m])                    # error rate
rate(http_request_duration_seconds_sum[5m]) / rate(http_request_duration_seconds_count[5m])   # avg latency
app_build_info                                         # which build is running
```

## CI/CD Flow
1. Developer pushes code to GitHub; a webhook notifies Jenkins.
2. Jenkins checks out the code, installs dependencies and runs the tests.
3. Jenkins builds the Docker image, tags it with the build number and `latest`, and pushes it to Docker Hub.
4. Jenkins builds the image with the build number, Git commit and build time baked in, then connects to the App EC2 over SSH, pulls it and replaces the running container.
5. A health check (`/health`) verifies the deployment.
6. Prometheus scrapes Node Exporter, cAdvisor and the app's `/metrics`; Grafana visualises them.
7. Cron on the App EC2 backs up logs nightly (02:00) and deletes logs older than 7 days (02:30).

## Pipeline Setup Summary
- Jenkins: Java 21, plugins Git, GitHub, Pipeline, NodeJS (tool named `node20`), SSH Agent, Credentials Binding.
- Jenkins credentials: `dockerhub-creds` (username/password), `app-ec2-ssh` (SSH private key).
- Edit `DOCKERHUB_USER` and `APP_HOST` at the top of the `Jenkinsfile`.
- Security groups: Jenkins 8080 (your IP), App 80 (public) + 22 (Jenkins), Monitoring 9090/3001 (your IP).

## Cron Automation (App EC2)
```bash
mkdir -p ~/scripts && cp scripts/*.sh ~/scripts/ && chmod +x ~/scripts/*.sh
crontab scripts/crontab.txt
```

## Author
<Yuvalekha> – DevOps Capstone Project
