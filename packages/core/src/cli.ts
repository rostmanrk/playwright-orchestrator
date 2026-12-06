#!/usr/bin/env node
import module from 'node:module';

const { directory } = module.enableCompileCache();
// Keep a user-set dir: `directory` is its versioned subdir (docs/decisions/0012)
if (directory) process.env.NODE_COMPILE_CACHE ??= directory;

await import('reflect-metadata');
await import('./commands/program.js');
