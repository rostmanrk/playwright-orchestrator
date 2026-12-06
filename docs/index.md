---
layout: home
hero:
    name: Playwright Orchestrator
    tagline: A distributed, queue-based test runner for Playwright — replaces static sharding with dynamic worker scheduling.
    actions:
        - theme: brand
          text: Get started
          link: /guide/getting-started
        - theme: alt
          text: Developer docs
          link: /developers
        - theme: alt
          text: GitHub
          link: https://github.com/rostmanrk/playwright-orchestrator
features:
    - title: Dynamic queue
      details: Workers pull tests from a shared queue at runtime. Fast workers pick up more, so no shard sits idle.
      link: /guide/how-it-works
    - title: EMA scheduling
      details: Tests run longest first, ordered by an exponential moving average of past durations, with flaky tests weighted up.
      link: /guide/how-it-works#ema-scheduling
    - title: Six storage backends
      details: File, PostgreSQL, MySQL, MongoDB, DynamoDB or Redis. Install only the adapter you use.
      link: /guide/adapters
    - title: Retry only failures
      details: Start the same run again and only failed tests, or tests from a dead shard, run again.
      link: /guide/cli#run
---
