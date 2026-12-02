# Setup Guide: From `git push` to a Monitored Deployment

Replace anything in `<angle brackets>` with your own values.

## Phase 0 - Accounts and tools
GitHub, Docker Hub and AWS accounts. Locally: Git, a terminal, optionally Node.js 18+.

## Phase 1 - Run locally
```bash
npm install && npm test        # expect: pass 12, fail 0
npm start                      # http://localhost:3000
ENABLE_CHAOS=true npm start    # shows the chaos buttons (PowerShell: $env:ENABLE_CHAOS="true"; npm start)
```

## Phase 2 - GitHub
1. Create a **public** repo `taskflow-devops` (no README/.gitignore/licence).
2. `git config --global user.name "Your Name"` and `git config --global user.email "you@example.com"`
3. Create a fine-grained Personal Access Token (Contents: Read and write). Use it as the password when pushing.
4. Push:
```bash
git init && git add . && git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/<user>/taskflow-devops.git
git push -u origin main
```

## Phase 3 - Docker Hub
Account Settings -> Personal access tokens -> new token (Read & Write). Copy it once. The `taskflow` repo is created by the first push; make sure it is **Public**.

## Phase 4 - AWS key pair and security groups
Key pair `devops-key` (RSA, `.pem`); on Mac/Linux run `chmod 400 devops-key.pem`.

| Group | Port | Source | Purpose |
|---|---|---|---|
| sg-jenkins | 22 | My IP | SSH |
| sg-jenkins | 8080 | My IP and 0.0.0.0/0 | Jenkins UI + GitHub webhook |
| sg-app | 22 | sg-jenkins and My IP | Deploy + SSH |
| sg-app | 80 | 0.0.0.0/0 | Public app |
| sg-app | 9100, 8080 | sg-monitor | Exporters |
| sg-monitor | 22 | My IP | SSH |
| sg-monitor | 9090, 3001 | My IP | Prometheus, Grafana |

Create all three groups first, then add the rules that reference each other.

## Phase 5 - Launch three EC2 instances (Ubuntu 24.04 LTS, key `devops-key`)

| Name | Size | Disk | Security group |
|---|---|---|---|
| jenkins-server | t3.medium (4 GB RAM) | 25 GB | sg-jenkins |
| app-server | t3.micro | 15 GB | sg-app |
| monitoring-server | t3.small | 15 GB | sg-monitor |

Note down each public and private IP. Public IPs change after stop/start; use private IPs for server-to-server traffic.

## Phase 6 - Connect
`ssh -i devops-key.pem ubuntu@<public-ip>` (or EC2 Instance Connect in the console).

## Phase 7 - Docker, Git, curl (all 3 servers)
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
exit    # log in again, then:
docker run --rm hello-world
```

## Phase 8 - Jenkins (jenkins-server)
Optional swap for 2 GB RAM machines:
```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```
Install Java first, then Jenkins:
```bash
sudo apt install -y fontconfig openjdk-21-jre
sudo wget -O /etc/apt/keyrings/jenkins-keyring.asc https://pkg.jenkins.io/debian-stable/jenkins.io-2026.key
echo "deb [signed-by=/etc/apt/keyrings/jenkins-keyring.asc] https://pkg.jenkins.io/debian-stable binary/" | sudo tee /etc/apt/sources.list.d/jenkins.list > /dev/null
sudo apt update && sudo apt install -y jenkins
sudo systemctl enable --now jenkins
sudo usermod -aG docker jenkins && sudo systemctl restart jenkins
```
The signing key is renewed periodically. If the key download or `apt update` fails, copy the current commands from https://www.jenkins.io/doc/book/installing/linux/.

In the browser (`http://<jenkins-public-ip>:8080`):
1. Unlock with `sudo cat /var/lib/jenkins/secrets/initialAdminPassword`, install suggested plugins, create the admin user.
2. Manage Jenkins -> Plugins -> install **NodeJS** and **SSH Agent**, then restart.
3. Manage Jenkins -> Tools -> NodeJS installations -> name **`node20`**, install automatically, version 20.x.
4. Manage Jenkins -> Credentials -> add:
   - `dockerhub-creds`: Username with password (Docker Hub username + access token)
   - `app-ec2-ssh`: SSH Username with private key (username `ubuntu`, full contents of `devops-key.pem`)

## Phase 9 - App server
```bash
mkdir -p ~/app-logs ~/scripts ~/backups
git clone https://github.com/<user>/taskflow-devops.git
cp ~/taskflow-devops/scripts/*.sh ~/scripts/ && chmod +x ~/scripts/*.sh
cd ~/taskflow-devops/monitoring
docker compose -f docker-compose.exporters.yml up -d
curl -s localhost:9100/metrics | head -3 && curl -s localhost:8080/metrics | head -3
```
Jenkins deploys the app itself; do not start it manually.

## Phase 10 - Configure the Jenkinsfile
Edit `DOCKERHUB_USER` and set `APP_HOST` to the app server's **private** IP, then commit and push.

## Phase 11 - Jenkins pipeline job
New Item -> `taskflow-pipeline` -> Pipeline. Tick **GitHub hook trigger for GITScm polling**. Definition: *Pipeline script from SCM*, Git, repo URL, branch `*/main`, script path `Jenkinsfile`. Save and **Build Now**.

Stages: Checkout -> Install Dependencies -> Test -> Docker Build -> Push to Docker Hub -> Deploy to App EC2 -> Verify Deployment.

Confirm: Docker Hub shows the tags, `docker ps` on the app server shows `taskflow`, and `http://<app-public-ip>` loads.

## Phase 12 - GitHub webhook
Repo -> Settings -> Webhooks -> Add: payload URL `http://<jenkins-public-ip>:8080/github-webhook/`, content type `application/json`, push events only. Recent Deliveries should show a 200. If 8080 cannot be exposed, use *Poll SCM* with `* * * * *`.

## Phase 13 - Monitoring (monitoring-server)
```bash
git clone https://github.com/<user>/taskflow-devops.git && cd taskflow-devops/monitoring
sed -i 's/APP_EC2_PRIVATE_IP/<app-private-ip>/g' prometheus.yml
docker compose -f docker-compose.monitoring.yml up -d
```
1. `http://<monitor-ip>:9090/targets` - all targets UP.
2. Grafana `http://<monitor-ip>:3001` (admin/admin) -> add Prometheus data source `http://prometheus:9090`.
3. Import dashboard **1860** (Node Exporter Full) and a cAdvisor dashboard.
4. CPU alert query: `100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[1m])) * 100)`, threshold above 80.
5. Trigger it: `curl -X POST "http://<app-public-ip>/api/chaos/cpu?seconds=120"`

## Phase 14 - Cron (app-server)
```bash
~/scripts/backup.sh && ~/scripts/cleanup_logs.sh
crontab ~/taskflow-devops/scripts/crontab.txt     # replaces the whole crontab
crontab -l
```
Backup at 02:00, cleanup at 02:30 daily.

## Phase 15 - Proof checklist
GitHub repo, EC2 console, Jenkins stage view + console output, Docker Hub tags, `docker ps`, live app + dashboard, Prometheus targets, Grafana dashboard + alert, `crontab -l` and `ls ~/backups`.

## Troubleshooting
| Symptom | Fix |
|---|---|
| `permission denied ... docker.sock` | `sudo usermod -aG docker jenkins`, restart Jenkins |
| Tool `node20` not found | Tool name must be exactly `node20` |
| SSH deploy `Permission denied (publickey)` | Re-paste the full `.pem` into `app-ec2-ssh`, username `ubuntu` |
| SSH deploy times out | sg-app port 22 must allow sg-jenkins; `APP_HOST` must be the private IP |
| Docker Hub push denied | Use the token as password; check `DOCKERHUB_USER` |
| Webhook red cross | Port 8080 not reachable from GitHub, or Jenkins public IP changed |
| Prometheus target DOWN | Open ports 9100, 8080, 80 on sg-app; check IP in `prometheus.yml` |
| Pull fails on app server | Make the Docker Hub repo public or run `docker login` |
| Jenkins slow or crashing | At least 2 GB RAM plus swap |

## Clean-up
Stop instances when idle; terminate them and release Elastic IPs after submission. Remove `-e ENABLE_CHAOS=true` from the Jenkinsfile before leaving the app online (chaos endpoints have no login).
