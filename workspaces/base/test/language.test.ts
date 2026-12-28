import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Input,
  callLanguage,
  config,
  ConflictError,
  ErrorDef,
  errorI18n,
  Fqn,
  languagePolicy,
  packageAssets,
  provider,
  testResets,
  type HandlerContext,
  Output,
  defineNamespace,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import { i18n } from '@leyyo/common-i18n';
import { CallerLanguage } from '@leyyo/caller-language';
import { locales } from '@leyyo/i18n-locale';
import { Controller, HTTP_RESPONSE, httpServer, MemoryHttpProvider } from '@leyyo/server';

/** The FQN prefix of the errors of this test file. */
const FQN = defineNamespace('velo.shop');

@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

@HttpApi('/orders')
class OrderApi {
  @Get()
  @Output('unknown')
  list(): Promise<{ language: string; locale: string }> {
    return contract({});
  }

  @Get('/locked')
  @Output('undefined')
  locked(): Promise<void> {
    return contract({});
  }

  @Get('/own')
  @Input('unknown')
  @Output('unknown')
  own(input?: unknown): Promise<{ ok: boolean }> {
    return contract(input);
  }
}

@Fqn('velo.shop.OrderController')
@Controller()
@CallerLanguage()
class OrderController extends OrderApi {
  override list(): Promise<{ language: string; locale: string }> {
    return Promise.resolve({ language: callLanguage.value, locale: callLanguage.locale });
  }

  override locked(): Promise<void> {
    return Promise.reject(new OrderLockedError({ orderId: 5 }));
  }

  /** Says its language itself, with a header name in lower case. */
  override own(_input?: unknown, ctx?: HandlerContext): Promise<{ ok: boolean }> {
    ctx?.find(HTTP_RESPONSE)?.setHeader('content-language', 'de');
    return Promise.resolve({ ok: true });
  }
}

let root = '';

/** The language a call gets for `header`: the body and `Content-Language` of a success answer. */
async function ask(
  server: MemoryHttpProvider,
  header: string,
): Promise<{ body: unknown; language: unknown }> {
  const reply = await server.inject({
    method: 'GET',
    path: '/orders',
    headers: { 'accept-language': header },
  });
  assert.equal(reply.status, 200);
  return { body: reply.body, language: reply.headers['Content-Language'] };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-server-language-'));
  const dir = path.join(root, 'assets', 'i18n');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'en.json'),
    JSON.stringify({ 'velo.shop.error': { OrderLockedError: 'Order {{orderId}} is locked' } }),
  );
  fs.writeFileSync(
    path.join(dir, 'en-x-foo-bar.json'),
    JSON.stringify({ 'velo.shop.error': { OrderLockedError: 'Foo order {{orderId}} is locked' } }),
  );
  // The default policy takes only the languages the application has texts in (nvl-1033).
  for (const language of ['pt', 'tr', 'zh']) {
    fs.writeFileSync(
      path.join(dir, `${language}.json`),
      JSON.stringify({ 'velo.shop.page': { title: language } }),
    );
  }
  packageAssets.useAppDir(path.join(root, 'assets'));
  config.load({ sources: [testTool.source()] });
});

afterEach(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
  await testResets.$testRun();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the language policy end to end', () => {
  test('[server-t237] without @leyyo/i18n-locale a call carries two-letter languages only', async () => {
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    testMatch.same(await ask(server, 'pt-BR'), {
      body: { language: 'pt', locale: 'pt' },
      language: 'pt',
    });
    testMatch.like(await ask(server, 'zh-Hant-TW'), { language: 'zh' });
    testMatch.like(await ask(server, 'en-x-foo-bar'), { language: 'en' });
    assert.equal((await ask(server, 'fil')).language, undefined);
  });

  test('[server-t238] with it regions, scripts, custom locales and aliases reach Content-Language', async () => {
    locales.register('en-x-foo-bar', { parent: 'en', aliases: ['en-Foo-Bar'] });
    locales.attach();
    errorI18n.use(i18n.errorSource);
    assert.equal(languagePolicy.isUsed, true);
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    testMatch.same(await ask(server, 'pt-br'), {
      body: { language: 'pt', locale: 'pt-BR' },
      language: 'pt-BR',
    });
    testMatch.like(await ask(server, 'zh-hant'), { language: 'zh-Hant' });
    testMatch.like(await ask(server, 'en-x-foo-bar'), { language: 'en-x-foo-bar' });
    testMatch.same(await ask(server, 'en-Foo-Bar, tr;q=0.5'), {
      body: { language: 'en', locale: 'en-x-foo-bar' },
      language: 'en-x-foo-bar',
    });
    const failed = await server.inject({
      method: 'GET',
      path: '/orders/locked',
      headers: { 'accept-language': 'en-Foo-Bar' },
    });
    assert.equal(failed.status, 409);
    assert.equal(failed.headers['Content-Language'], 'en-x-foo-bar');
    testMatch.like(failed.body, { message: 'Foo order 5 is locked' });
  });

  test('[server-t239] an answer in the language of the call varies by Accept-Language', async () => {
    errorI18n.use(i18n.errorSource);
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const headers = { 'accept-language': 'tr' };
    const ok = await server.inject({ method: 'GET', path: '/orders', headers });
    assert.equal(ok.headers['Content-Language'], 'tr');
    assert.ok(ok.headers['Vary']?.includes('Accept-Language'));
    const failed = await server.inject({ method: 'GET', path: '/orders/locked', headers });
    assert.notEqual(failed.headers['Content-Language'], undefined);
    assert.ok(failed.headers['Vary']?.includes('Accept-Language'));
    const own = await server.inject({ method: 'GET', path: '/orders/own', headers });
    assert.equal(own.headers['content-language'], 'de');
    assert.equal(own.headers['Content-Language'], undefined);
  });
  test('[server-t240] an error answer names the language its message is in, en without a text of the call', async () => {
    errorI18n.use(i18n.errorSource);
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const turkish = await server.inject({
      method: 'GET',
      path: '/orders/locked',
      headers: { 'accept-language': 'tr' },
    });
    testMatch.like(turkish.body, { message: 'Order 5 is locked' });
    assert.equal(turkish.headers['Content-Language'], 'en');
    const english = await server.inject({
      method: 'GET',
      path: '/orders/locked',
      headers: { 'accept-language': 'en' },
    });
    assert.equal(english.headers['Content-Language'], 'en');
  });
});
