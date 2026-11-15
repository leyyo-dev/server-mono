import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  callLanguage,
  config,
  ConflictError,
  ErrorDef,
  errorTexts,
  Fqn,
  languagePolicy,
  packageAssets,
  provider,
  testResets,
  type HandlerContext,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { contract, Get, HttpApi } from '@leyyo/common-http';
import { texts } from '@leyyo/common-i18n';
import { CallerLanguage } from '@leyyo/caller-language';
import { locales } from '@leyyo/i18n-locale';
import { Controller, HTTP_RESPONSE, httpServer, MemoryHttpProvider } from '@leyyo/server';

@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'acme.shop.OrderLockedError' })
class OrderLockedError extends ConflictError {}

@HttpApi('/orders')
class OrderApi {
  @Get()
  list(): Promise<{ language: string; locale: string }> {
    return contract({});
  }

  @Get('/locked')
  locked(): Promise<void> {
    return contract({});
  }

  @Get('/own')
  own(): Promise<{ ok: boolean }> {
    return contract({});
  }
}

@Fqn('acme.shop.OrderController')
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
  expect(reply.status).toBe(200);
  return { body: reply.body, language: reply.headers['Content-Language'] };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-server-language-'));
  const dir = path.join(root, 'assets', 'i18n');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'en.json'),
    JSON.stringify({ 'acme.shop.error': { OrderLockedError: 'Order {{orderId}} is locked' } }),
  );
  fs.writeFileSync(
    path.join(dir, 'en-x-foo-bar.json'),
    JSON.stringify({ 'acme.shop.error': { OrderLockedError: 'Foo order {{orderId}} is locked' } }),
  );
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

describe('[7.1] the language policy end to end', () => {
  it('[7.1.1] without @leyyo/i18n-locale a call carries two-letter languages only', async () => {
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    expect(await ask(server, 'pt-BR')).toEqual({
      body: { language: 'pt', locale: 'pt' },
      language: 'pt',
    });
    expect(await ask(server, 'zh-Hant-TW')).toMatchObject({ language: 'zh' });
    expect(await ask(server, 'en-x-foo-bar')).toMatchObject({ language: 'en' });
    expect((await ask(server, 'fil')).language).toBeUndefined();
  });

  it('[7.1.2] with it regions, scripts, custom locales and aliases reach Content-Language', async () => {
    locales.register('en-x-foo-bar', { parent: 'en', aliases: ['en-Foo-Bar'] });
    locales.attach();
    errorTexts.use(texts.errorSource);
    expect(languagePolicy.isUsed).toBe(true);
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    expect(await ask(server, 'pt-br')).toEqual({
      body: { language: 'pt', locale: 'pt-BR' },
      language: 'pt-BR',
    });
    expect(await ask(server, 'zh-hant')).toMatchObject({ language: 'zh-Hant' });
    expect(await ask(server, 'en-x-foo-bar')).toMatchObject({ language: 'en-x-foo-bar' });
    expect(await ask(server, 'en-Foo-Bar, tr;q=0.5')).toEqual({
      body: { language: 'en', locale: 'en-x-foo-bar' },
      language: 'en-x-foo-bar',
    });
    const failed = await server.inject({
      method: 'GET',
      path: '/orders/locked',
      headers: { 'accept-language': 'en-Foo-Bar' },
    });
    expect(failed.status).toBe(409);
    expect(failed.headers['Content-Language']).toBe('en-x-foo-bar');
    expect(failed.body).toMatchObject({ message: 'Foo order 5 is locked' });
  });

  it('[7.1.3] an answer in the language of the call varies by Accept-Language', async () => {
    errorTexts.use(texts.errorSource);
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const headers = { 'accept-language': 'tr' };
    const ok = await server.inject({ method: 'GET', path: '/orders', headers });
    expect(ok.headers['Content-Language']).toBe('tr');
    expect(ok.headers['Vary']).toContain('Accept-Language');
    const failed = await server.inject({ method: 'GET', path: '/orders/locked', headers });
    expect(failed.headers['Content-Language']).toBeDefined();
    expect(failed.headers['Vary']).toContain('Accept-Language');
    const own = await server.inject({ method: 'GET', path: '/orders/own', headers });
    expect(own.headers['content-language']).toBe('de');
    expect(own.headers['Content-Language']).toBeUndefined();
  });
});
