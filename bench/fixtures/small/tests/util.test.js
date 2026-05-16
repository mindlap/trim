import { test } from 'node:test';
import assert from 'node:assert';
import { normalize, slugify, titleCase } from '../src/util.js';

test('normalize trims and lowercases', () => {
  assert.strictEqual(normalize('  Hello World  '), 'hello world');
  assert.strictEqual(normalize(null), '');
});

test('slugify dasherizes', () => {
  assert.strictEqual(slugify('Hello World!'), 'hello-world');
});

test('titleCase uppercases words', () => {
  assert.strictEqual(titleCase('hello world'), 'Hello World');
});
