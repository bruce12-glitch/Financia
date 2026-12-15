import test from 'node:test';
import assert from 'node:assert/strict';
import { stripBasePath, withBasePath } from './routeHelper.ts';

test('stripBasePath handles root baseUrl cleanly', () => {
  assert.equal(stripBasePath('/', '/'), '/');
  assert.equal(stripBasePath('/portfolio', '/'), '/portfolio');
  assert.equal(stripBasePath('/backtest/', '/'), '/backtest/');
  assert.equal(stripBasePath('terminal', ''), '/terminal');
});

test('stripBasePath strips subpath baseUrl without affecting unrelated prefixes', () => {
  assert.equal(stripBasePath('/Financia/', '/Financia/'), '/');
  assert.equal(stripBasePath('/Financia', '/Financia/'), '/');
  assert.equal(stripBasePath('/Financia/portfolio', '/Financia/'), '/portfolio');
  assert.equal(stripBasePath('/Financia/backtest', '/Financia'), '/backtest');
  assert.equal(stripBasePath('/FinanciaAdmin', '/Financia/'), '/FinanciaAdmin');
  assert.equal(stripBasePath('/portfolio', '/Financia/'), '/portfolio');
});

test('withBasePath joins routes and baseUrl without double slashes', () => {
  assert.equal(withBasePath('/', '/'), '/');
  assert.equal(withBasePath('/portfolio', '/'), '/portfolio');
  assert.equal(withBasePath('portfolio', '/'), '/portfolio');
  assert.equal(withBasePath('/', '/Financia/'), '/Financia/');
  assert.equal(withBasePath('/', '/Financia'), '/Financia/');
  assert.equal(withBasePath('/portfolio', '/Financia/'), '/Financia/portfolio');
  assert.equal(withBasePath('backtest', '/Financia/'), '/Financia/backtest');
  assert.equal(withBasePath('///screener', '/Financia/'), '/Financia/screener');
});
