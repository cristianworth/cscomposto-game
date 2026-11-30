import test from 'node:test';
import assert from 'node:assert/strict';

test('controlled assertion failure', () => assert.equal('observed', 'expected'));
