#!/usr/bin/env node
import { startCoreHttpServer } from './http/server';

async function main() {
  try {
    await startCoreHttpServer();
  } catch (error) {
    console.error('[external-brain core] failed to start:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

void main();
