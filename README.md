
# AI Command Bridge — Cloud-Connected PC Runtime + Mobile Continuation

AI Command Bridge runs the AI agent on your **PC (inside the VS Code extension runtime)** while your phone acts as a **remote control + response interface**. The architecture separates local agent execution from cloud-connected communication infrastructure, enabling remote access, streamed responses, command approvals, and session continuity.

The system combines a PC-side agent runtime, a backend relay service, and a mobile client, with containerized deployment and cloud infrastructure supporting the communication layer.

You can:
- run the same agent from mobile,
- approve/deny commands remotely,
- see streamed responses,
- continue from where you left off after reconnecting mobile,
- access the agent through a cloud-connected relay without moving execution off the host PC.

---

## 1. Architecture Overview

```text
                 MOBILE CLIENT
              (React Native / Expo)
                       |
                       | HTTPS / WebSocket
                       |
                CLOUD INFRASTRUCTURE
              +-----------------------+
              | Backend Bridge Server |
              |  Node.js / Socket.IO  |
              |                       |
              | Session Management     |
              | Pairing / Auth        |
              | Event Relay           |
              +-----------------------+
                       |
                       | WebSocket Relay
                       |
              PC / VS CODE EXTENSION
              +-----------------------+
              |     Agent Runtime     |
              |                       |
              | AI Agent / Copilot    |
              | Tools / File Editing  |
              | Command Execution     |
              | Approval Processing  |
              +-----------------------+
```

### **Infrastructure Responsibilities**

| Component            | Responsibility                                                            |
| -------------------- | ------------------------------------------------------------------------- |
| PC Runtime           | AI agent execution, tools, file modifications, terminal commands          |
| Backend Bridge       | WebSocket communication, session coordination, pairing, event relay       |
| Mobile Client        | Remote input, response streaming, command approvals, session continuation |
| Cloud Infrastructure | Remote connectivity, backend hosting, service availability, deployment    |
| Container Runtime    | Isolated and reproducible service deployment                              |

Agent execution remains on the PC. The backend handles communication and coordination rather than executing agent commands on the cloud server.

## **2. Cloud Infrastructure & Deployment**

The backend bridge is designed for cloud-hosted deployment, allowing the PC runtime and mobile client to communicate without depending exclusively on local-network connectivity.

### **Infrastructure Stack**

- **Cloud Provider:** AWS
    
- **Compute:** AWS EC2
    
- **Containerization:** Docker
    
- **Container Orchestration:** Kubernetes / Amazon EKS
    
- **Infrastructure as Code:** Terraform
    
- **Networking:** HTTP, WebSockets, reverse proxy, CDN-compatible architecture
    
- **Access Control:** API-key authentication and controlled pairing
    
- **Monitoring:** Service health checks, structured logs, metrics, and alerting
    
- **CI/CD:** GitHub Actions-based build and deployment automation
    

### **Deployment Architecture**

```
                   Mobile App
                       |
                 HTTPS / WSS
                       |
              Cloud Load Balancer
                       |
               Backend Bridge API
                  /         \
             WebSocket    REST API
                Relay    Pairing/Auth
                   |
              VS Code Runtime
                   |
             Local Agent Execution
```

The backend relay can be deployed as a containerized service on AWS infrastructure. Containerized deployment enables consistent environments across development and cloud-hosted deployments, while infrastructure automation supports repeatable provisioning and deployment workflows.

### **Containerization**

The backend service can be packaged using Docker to provide:

- reproducible application environments,
    
- dependency isolation,
    
- consistent local and cloud deployment,
    
- simplified service updates,
    
- container-based health checks.
    

### **Cloud Deployment Options**

The backend service architecture supports deployment on:

- **AWS EC2:** Containerized backend hosting.
    
- **Amazon EKS:** Kubernetes-based orchestration for container deployment, service management, scaling, and availability.
    
- **Docker-based environments:** Local development and deployment across infrastructure environments.
    

Infrastructure provisioning and service deployment workflows can be managed through Terraform and GitHub Actions.

## **3. Install GitHub Copilot CLI**

Copilot CLI is optional for this bridge runtime today, but install it now so your machine is ready for direct CLI workflows.

### **Prerequisites**

- GitHub account with Copilot access
    
- `gh` (GitHub CLI)
    

### **Install** `gh`

Linux (Debian/Ubuntu):

```
sudo apt update
sudo apt install gh
```

Authenticate:

```
gh auth login
```

### **Install Copilot CLI extension**

```
gh extension install github/gh-copilot
```

Verify:

```
gh copilot --help
```

Optional smoke test:

```
gh copilot suggest "how do I list files in bash"
```

## **4. Start Backend Bridge**

### **Local Development**

From the repository root:

```
cd ai-command-bridge/backend
npm install
npm run build
npm run dev
```

The server should be available at:

```
http://<PC-LAN-IP>:3500
```

If needed, open firewall port `3500` for LAN devices.

### **Cloud Deployment**

The backend bridge is designed to run as a containerized service on cloud infrastructure.

A typical deployment workflow:

1. Build the backend application.
    
2. Package the backend service into a Docker image.
    
3. Push the image to a container registry.
    
4. Provision infrastructure and deployment resources.
    
5. Deploy the service to EC2 or Kubernetes/EKS.
    
6. Configure HTTPS/WSS endpoints and networking.
    
7. Configure health checks, logging, and monitoring.
    
8. Roll out updates through CI/CD automation.
    

Environment-specific configuration should be injected at deployment time rather than hardcoded into the application.

## **5. Run VS Code Extension on PC**

1. Open folder `ai-command-bridge/extension` in VS Code.
    
2. Install dependencies:
    

```
npm install
npm run build
```

3. Press `F5` to launch Extension Development Host.
    
4. In the dev host, run command: **AI Bridge: Connect**.
    
5. Set `ai-bridge.serverUrl` to your backend URL and provide API key.
    
6. You will get a 6-digit pairing code.
    

At this point, the agent runtime is active on PC.

The PC remains the execution environment for the AI agent, its tools, file operations, and terminal commands.

## **6. Run Mobile App and Pair**

From the repository root:

```
cd ai-command-bridge/mobile
npm install
npx expo start
```

On mobile:

1. Open **Settings** tab.
    
2. Enter backend URL and API key.
    
3. Connect.
    
4. Enter the 6-digit pairing code from VS Code.
    

For local development:

```
http://<PC-LAN-IP>:3500
```

For cloud deployment, configure the mobile client and VS Code extension to use the deployed backend endpoint.

## **7. CI/CD & Deployment Automation**

The deployment architecture supports automated build, validation, and rollout workflows.

### **CI/CD Pipeline**

```
       Developer Push
             |
             v
       GitHub Repository
             |
             v
       GitHub Actions
             |
       +-----+------+
       |            |
    Build/Test   Validation
       |            |
       +-----+------+
             |
             v
        Docker Build
             |
             v
      Container Registry
             |
             v
     Cloud Deployment
      EC2 / EKS
             |
             v
     Health Checks & Logs
```

Deployment automation can handle:

- dependency installation,
    
- build validation,
    
- application testing,
    
- Docker image builds,
    
- image versioning,
    
- deployment rollouts,
    
- post-deployment health checks.
    

Infrastructure configuration can be managed through Terraform to maintain reproducible infrastructure environments.

## **8. Security & Operational Reliability**

The architecture separates the agent runtime from remote connectivity infrastructure, limiting the responsibilities and trust boundaries of each component.

Security and operational considerations include:

- API-key-based authentication,
    
- six-digit device pairing,
    
- command approval and denial workflows,
    
- host-side execution control,
    
- separation of remote communication and local command execution,
    
- process isolation for execution environments,
    
- environment-based configuration and secret handling,
    
- containerized backend deployment,
    
- service health checks,
    
- structured logging,
    
- monitoring and alerting,
    
- controlled deployment workflows.
    

Remote communication does not directly execute commands on the cloud relay. Commands are processed through the PC-side runtime and approval mechanisms.

## **9. What Runs Where**

- **PC (source of truth):** AI loop, tools, file edits, command execution, approvals processing.
    
- **Backend bridge:** WebSocket relay between extension and mobile, pairing, session coordination.
    
- **Mobile app:** UI mirror + input device for messages, model/mode control, allow/deny.
    
- **Cloud infrastructure:** Backend service hosting, remote connectivity, deployment, and service monitoring.
    

## **10. Continue from Where You Left Off**

When mobile re-pairs to the same active extension session, the extension replays recent chat history to mobile.

That means mobile can recover:

- previous user/assistant messages,
    
- tool action summaries attached to assistant messages,
    
- ongoing flow context from the same PC-side agent session.
    

Notes:

- Session persistence is tied to the active extension session.
    
- If extension restarts and session is recreated, a new pairing is required.
    

## **11. "Just Like CLI" Behavior Status**

Currently supported end-to-end:

- message send/receive (mobile ↔ extension),
    
- streamed response chunks,
    
- command allow/deny flow,
    
- model selection,
    
- mode sync (`agent`, `ask`, `plan`),
    
- cancel current generation,
    
- session history replay on re-pair.
    

Roadmap for fuller CLI parity (next):

- direct process adapter to mirror raw `gh copilot` terminal transcript/events,
    
- richer command execution timeline with exact stdout/stderr chunks,
    
- explicit run/session IDs exposed in mobile UI.
    

## **12. Quick Troubleshooting**

### **Mobile cannot connect**

- Verify backend is running.
    
- Use PC LAN IP (not `localhost`) on phone for local development.
    
- For cloud deployment, verify backend endpoint, DNS, HTTPS/WSS, and networking configuration.
    
- Verify the backend port is reachable.
    

### **Paired but no responses**

- Ensure VS Code extension is connected and Copilot is signed in.
    
- Check VS Code output logs for extension errors.
    
- Check backend logs and service health.
    

### **Approval seems stuck**

- App retries approval delivery automatically.
    
- If session changed, re-pair with the latest code.
    

### **Cloud deployment issues**

- Verify container health and deployment status.
    
- Check backend application logs.
    
- Verify WebSocket connectivity through the reverse proxy/load balancer.
    
- Confirm API configuration and environment variables.
    
- Check service monitoring and alerting for backend errors.
