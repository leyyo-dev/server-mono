import { strict as assert } from 'node:assert';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { developerWarnings, Field, Input, Output, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Post, Upload, type HttpFile } from '@leyyo/common-http';
import { Controller, httpServer, readBody, uploadContent } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

/** Where `@leyyo/file-probe` keeps its `fileProber` (`FILE_PROBER_KEY`). */
const FILE_PROBER = Symbol.for('@leyyo/file-probe/prober');

/** The first bytes of a PNG. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

/** The first bytes of a program (ELF). */
const PROGRAM = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0]);

class AvatarDto {
  @Upload({ maxSizeBytes: 100, types: ['image/png'] })
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
}

class NoteDto {
  @Upload()
  @Field('leyyo.http.HttpFile')
  note!: HttpFile;
}

@Controller({ path: '/avatars' })
class AvatarController {
  @Post()
  @Input(AvatarDto)
  @Output('unknown')
  save(input: AvatarDto): Record<string, unknown> {
    return { size: input.image.size };
  }

  @Post('/notes')
  @Input(NoteDto)
  @Output('unknown')
  note(input: NoteDto): Record<string, unknown> {
    return { size: input.note.size };
  }
}

/** A sniffer as `@leyyo/file-probe` keeps it: a PNG is what starts with the PNG signature. */
function attachSniffer(): { readonly heads: Uint8Array[] } {
  const heads: Uint8Array[] = [];
  const sniffer = {
    headBytes: 8,
    sniff: (head: Uint8Array, declared: string | undefined) => {
      heads.push(head);
      const detected = head[0] === 0x89 ? 'image/png' : 'application/x-elf';
      return Promise.resolve({ detected, isMatch: detected === declared });
    },
  };
  (globalThis as Record<symbol, unknown>)[FILE_PROBER] = sniffer;
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, FILE_PROBER);
  });
  return { heads };
}

const file = (bytes: Uint8Array, type: string): File =>
  new File([new Uint8Array(bytes)], 'avatar.png', { type });

afterEach(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('the content of uploads', () => {
  test('[server-t551] a file whose content contradicts its declared type is refused, once @leyyo/file-probe is imported', async () => {
    const { heads } = attachSniffer();
    assert.equal(uploadContent.isChecked, true);
    const memory = memoryServer([AvatarController]);
    const send = (image: File) =>
      memory.inject({ method: 'POST', path: '/orders-api/avatars', files: { image: [image] } });
    testMatch.like(await send(file(PNG, 'image/png')), { status: 201, body: { size: 12 } });
    // Only the first headBytes are read
    assert.equal(heads[0]?.length, 8);
    testMatch.like(await send(file(PROGRAM, 'image/png')), {
      status: 422,
      body: { name: 'leyyo.http.UploadContentMismatchError' },
    });
    // A declared type the field refuses is answered on its own, its content never read
    const sniffed = heads.length;
    assert.equal((await send(file(PROGRAM, 'text/plain'))).status, 422);
    assert.equal(heads.length, sniffed);
  });

  test('[server-t552] without @leyyo/file-probe a route with types is warned of once at mount, never per request', async () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    assert.equal(uploadContent.isChecked, false);
    const memory = memoryServer([AvatarController]);
    const keys = () =>
      warned.mock.calls.filter((c) => c[0] === 'leyyo.http.upload.content.unchecked');
    assert.equal(keys().length, 1);
    testMatch.like(keys()[0]?.[2], { route: 'POST /orders-api/avatars', fields: ['image'] });
    const reply = await memory.inject({
      method: 'POST',
      path: '/orders-api/avatars',
      files: { image: [file(PROGRAM, 'image/png')] },
    });
    // Only the declared type is checked then
    assert.equal(reply.status, 201);
    assert.equal(keys().length, 1);
  });

  test('[server-t553] a cut tus chunk is read as the bytes that arrived; another cut body fails', async () => {
    const cut = async function* (): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(Uint8Array.from([1, 2, 3]));
      yield Uint8Array.from([4, 5]);
      throw new Error('aborted');
    };
    const limits = { bodyLimitBytes: 1024, uploadLimitBytes: 1024 };
    const read = await readBody(
      cut(),
      { 'content-type': 'application/offset+octet-stream', 'content-length': '100' },
      limits,
    );
    testMatch.same([...(read.raw ?? [])], [1, 2, 3, 4, 5]);
    await assert.rejects(
      readBody(cut(), { 'content-type': 'application/octet-stream' }, limits),
      /aborted/,
    );
  });
});
