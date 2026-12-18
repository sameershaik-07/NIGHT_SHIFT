# NIGHT_SHIFT

An autonomous overnight software-engineering crew built for the WeMakeDevs
**Night Shift** hackathon (Dec 17–23, 2026) on top of **Tirion + Vortex**,
**Omega**, and **SonarQube Cloud**.

> Working title. The full project description, architecture and demo will be
> documented here as the crew comes online.

## Stack

- **Tirion** (with **Vortex** Guide/Verify/Solve loop) — coding agent
- **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) — agent runtime, memory and scheduled/crash-safe workflows
- **SonarQube Cloud** — static analysis and quality gate on `main`
- **OpenCode Go** — model provider (OpenAI-compatible, `https://opencode.ai/inference/go/v1`)

## License

MIT — see [LICENSE](./LICENSE).
