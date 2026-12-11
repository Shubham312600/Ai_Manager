import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExecutionUnavailableError,
  executeWorkspaceFile,
  runConfinedTerminalCommand,
} from '../services/executionEngine.ts';

test('workspace file execution fails closed until an isolated worker is configured', async () => {
  await assert.rejects(
    executeWorkspaceFile('projects/example.js'),
    (error: unknown) => error instanceof ExecutionUnavailableError && error.status === 503,
  );
});

test('terminal execution fails closed until an isolated worker is configured', async () => {
  await assert.rejects(
    runConfinedTerminalCommand('echo must-not-run', 'projects'),
    (error: unknown) => error instanceof ExecutionUnavailableError && error.status === 503,
  );
});
