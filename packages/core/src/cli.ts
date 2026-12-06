#!/usr/bin/env node
import module from 'node:module';

// Enabled before loading the CLI so its own modules are cached too.
// Children don't inherit the cache unless it is set in the env, so spawned Playwright processes get it this way.
const { directory } = module.enableCompileCache();
// A directory the user set is kept: `directory` is then its versioned subdirectory, and children would nest another.
if (directory) process.env.NODE_COMPILE_CACHE ??= directory;

await import('reflect-metadata');
await import('./commands/program.js');
