---
description: "Playwright's --shard pre-assigns tests before the run; Playwright Orchestrator balances work at runtime from a shared queue. Feature comparison."
---

# Why not native sharding?

Playwright's `--shard` pre-assigns tests before execution. Playwright Orchestrator uses a shared queue workers pull from at runtime:

![Timeline](https://github.com/rostmanrk/playwright-orchestrator/raw/main/assets/timeline.png)

| Feature            | Playwright `--shard`       | Playwright Orchestrator                           |
| ------------------ | -------------------------- | ------------------------------------------------- |
| Execution model    | Pre-assigned static shards | Workers pull from shared queue                    |
| Split method       | By test count              | By predicted duration (EMA)                       |
| Dynamic balancing  | No — fixed at run start    | Yes — fast workers pick up more                   |
| Flakiness-aware    | No                         | Yes — flaky tests scheduled first                 |
| Rerun strategy     | Re-run entire shard        | Start a new worker for failed tests only          |
| Persistent history | No                         | Yes — ordering improves over time                 |
| Storage            | None                       | File, PostgreSQL, MySQL, MongoDB, DynamoDB, Redis |
