import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, onTestFinished, test } from 'vitest';
import { type DeveloperError, Field, Input, Output, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Post, Upload, type HttpFile } from '@leyyo/common-http';
import {
  Controller,
  httpServer,
  MemoryHttpProvider,
  MemoryHttpSetup,
  UPLOAD_FILE_PREFIX,
  uploadFiles,
  UploadStorage,
  type UploadedFile,
} from '@leyyo/server';

class AvatarDto {
  @Upload()
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
}

@Controller({ path: '/avatars' })
class AvatarController {
  @Post()
  @Input(AvatarDto)
  @Output('unknown')
  async save(input: AvatarDto): Promise<Record<string, unknown>> {
    const file = input.image as UploadedFile;
    const keepAs = path.join(os.tmpdir(), `leyyo-avatar-${String(process.pid)}.txt`);
    onTestFinished(() => {
      fs.rmSync(keepAs, { force: true });
    });
    await file.moveTo(keepAs);
    return { path: file.path, text: fs.readFileSync(keepAs, 'utf8') };
  }
}

@Controller({ path: '/temp' })
@UploadStorage('temp')
class TempController {
  @Post()
  @Input(AvatarDto)
  @Output('unknown')
  save(input: AvatarDto): string | undefined {
    return (input.image as UploadedFile).path;
  }
}

/** A server without a disk, as an edge runtime is. */
class DisklessProvider extends MemoryHttpProvider {
  override readonly canWriteTempFiles: boolean = false;

  static attachNew(): MemoryHttpProvider {
    return new MemoryHttpSetup(undefined, (o, n) => new DisklessProvider(n, o)).attach();
  }
}

afterEach(() => {
  httpServer.$testReset();
  uploadFiles.$testReset();
  provider.$testClear('http-server');
});

describe('upload files', () => {
  test('[server-t383] a file kept in memory has the same shape: no path, and moveTo writes it', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [AvatarController] });
    const reply = await memory.inject({
      method: 'POST',
      path: '/avatars',
      files: { image: [new File(['in memory'], 'a.txt', { type: 'text/plain' })] },
    });
    assert.equal(reply.status, 201);
    const body = reply.body as Record<string, unknown>;
    assert.equal(body['text'], 'in memory');
    assert.ok(String(body['path']).endsWith(`leyyo-avatar-${String(process.pid)}.txt`));
  });

  test('[server-t384] the sweep at start removes the temp files a stopped process left, never those of a running one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-sweep-'));
    onTestFinished(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const write = (name: string): string => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, 'x');
      return file;
    };
    // A process id no process has (above the largest a system gives).
    const gone = write(`${UPLOAD_FILE_PREFIX}2147483646-gone`);
    const running = write(`${UPLOAD_FILE_PREFIX}${String(process.ppid)}-running`);
    const before = write(`${UPLOAD_FILE_PREFIX}${String(process.pid)}-before`);
    fs.utimesSync(before, new Date(2000, 0, 1), new Date(2000, 0, 1));
    const own = write(`${UPLOAD_FILE_PREFIX}${String(process.pid)}-own`);
    const other = write('other.txt');
    assert.equal(await uploadFiles.sweep(dir), 2);
    assert.equal(fs.existsSync(gone), false);
    assert.equal(fs.existsSync(before), false);
    for (const kept of [running, own, other]) {
      assert.equal(fs.existsSync(kept), true, kept);
    }
    // Once per folder and process.
    write(`${UPLOAD_FILE_PREFIX}2147483646-again`);
    assert.equal(await uploadFiles.sweep(dir), 2);
  });

  test('[server-t385] temp files on a server without a disk are refused at mount, for the routes that take files', () => {
    DisklessProvider.attachNew();
    const error = testTool.errorOf(() =>
      httpServer.mount({ controllers: [TempController] }),
    ) as DeveloperError;
    assert.equal(error.code, 'leyyo.http.upload-storage-unsupported');
  });
});
