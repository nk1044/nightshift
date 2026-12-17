# Tech Stack & Resources

## Tirion (Sonar's coding agent, required as the main tool)
- Free while in beta. Runs on desktop and in the terminal on macOS, Linux, and Windows. Supports 31 model providers and local models through Ollama or LM Studio. SonarQube checks are built in (the "Vortex" feature).
- Install script: `https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh`. Read the docs before running it.
- **Headless mode:** `tirion --prompt "..."`. This is how Omega agents call Tirion as a worker.

### Model access without an API key
Tirion can sign in with a subscription you already have instead of an API key:
- **Claude plan** (Pro/Max), using provider profile `claude_code` (the name in `tirion providers list`; our model profile is `claude-sonnet`). It "runs through your own Claude Code". Requires Claude Code installed and signed in (`claude auth login`), then pick "Claude plan" in Tirion's `/setup`. Details: https://www.tirioncode.com/reference/models/subscriptions/ and https://www.tirioncode.com/reference/models/claude-plan/
- **ChatGPT sign-in**, which works on free plans too: `tirion auth login chatgpt --device`
- **GitHub Copilot**: `tirion auth login github-copilot`
- **Local model, free**: run `ollama serve`, then `ollama pull qwen3-coder:latest`, then choose Ollama with "No authentication" in `/setup`. Ollama asks for a 65k context window by default, so it needs a decent machine.

### Useful headless flags (for Omega workers)
- `--cd DIR` sets the working repo.
- `--mode build` sets the mode.
- `--prompt-permission-mode fail-on-ask` means the run never waits for a human.
- `--format result-json --result-file out.json` writes a machine-readable result. Read `.final_text`.
- `--timeout SECONDS` and `--max-model-requests N` set limits.
- `--build-provider-profile claude_code` pins the provider.
- `--mcp-config @file` adds MCP servers, such as the SonarQube MCP server.

Exit codes: 0 done, 1 failed, 2 bad command, **75 provider connection lost (safe to retry)**, 130/143 cancelled or timed out.
- Docs:
  - https://www.tirioncode.com/docs/ (install)
  - https://www.tirioncode.com/docs/quickstart/
  - https://www.tirioncode.com/docs/providers/
  - https://www.tirioncode.com/docs/local-models/
  - https://www.tirioncode.com/docs/vortex/ (SonarQube checks)
  - https://www.tirioncode.com/docs/automation/ (headless)
  - https://www.tirioncode.com/docs/mcp/
  - Repo: https://github.com/tirioncode/tirion
  - Website: https://fandf.co/4fYVui1

## Omega (Future AGI's agent framework, required as the runtime)
- Apache-2.0. Written in TypeScript, with a Python client (`omega-client` on PyPI). Needs **Node.js 22.18+**.
- CLI: `npm i -g @future-agi/omega`, then `omega setup` and `omega init`.
- Libraries: `npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory`
- ⚠️ **Never install `@omega/*` packages from npm.** That scope belongs to someone else. Only use `@future-agi/*`.
- Features: durable runs with a file-backed store, `defineCrew` for agent teams, Omega Memory, scheduled agents, MCP connectors, a CLI/TUI, and 33 model providers.
- Links:
  - Repo: https://github.com/future-agi/omega
  - Quickstart: https://github.com/future-agi/omega/blob/main/docs/public-docs/get-started/quickstart.md
  - Docs index: https://github.com/future-agi/omega/blob/main/docs/public-docs/index.md
  - Cookbook (60 recipes): https://github.com/future-agi/omega/blob/main/examples/cookbook/README.md
  - **Key recipes** (under `examples/cookbook/`):
    - `39-crash-safe-workflow` → pull-the-plug / resume
    - `41-nightly-scheduled-agent` → overnight schedule
    - `45-triage-handoff-desk` → agent handoffs
    - `46-planner-solver-verifier-team` → multi-agent roles
    - `52-supervise-cli-subagents` → run Tirion as a worker
  - How-tos:
    - https://github.com/future-agi/omega/blob/main/docs/public-docs/how-to/multi-agent/supervise-cli-coding-agents.md
    - https://github.com/future-agi/omega/blob/main/docs/public-docs/how-to/workflows/schedule-a-nightly-agent.md
    - https://github.com/future-agi/omega/blob/main/docs/public-docs/how-to/workflows/resume-after-a-crash.md
  - npm: https://www.npmjs.com/package/@future-agi/omega · PyPI: https://pypi.org/project/omega-client/

## SonarQube Cloud (required, free for public repos)
- Sign up: https://www.sonarsource.com/products/sonarqube/cloud/signup-free/
- Connect a GitHub repo: https://docs.sonarsource.com/sonarqube-cloud/getting-started/github/
- SonarQube MCP server, which lets agents read SonarQube issues: https://docs.sonarsource.com/sonarqube-mcp-server/
- The goal is for the **quality gate to pass on `main`**.

## Hackathon pages
- Main: https://www.wemakedevs.org/hackathons/nightshift
- Rules: https://www.wemakedevs.org/hackathons/nightshift/rules
- Schedule: https://www.wemakedevs.org/hackathons/nightshift/schedule
- Resources: https://www.wemakedevs.org/hackathons/nightshift/resources
- Code of Conduct: https://www.wemakedevs.org/coc

## Social handles (for the social bonus)
- X: https://x.com/SonarSource · https://x.com/FutureAGI_ · https://x.com/WeMakeDevs
- LinkedIn: https://www.linkedin.com/company/sonarsource/ · https://www.linkedin.com/company/futureagi/ · https://www.linkedin.com/company/wemakedevs
