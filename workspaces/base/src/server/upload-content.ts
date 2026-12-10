import { BaseError, developerWarnings, type WarningTarget } from '@leyyo/core';
import type { FieldSource, HttpFile, HttpRequest } from '@leyyo/common-http';
import { UploadContentMismatchError } from './errors/upload-content-mismatch.error.ts';

/**
 * The key under which `@leyyo/file-probe` keeps its `fileProber` on `globalThis`
 * (`FILE_PROBER_KEY`); read there, so the package is an optional peer that is never imported.
 */
const FILE_PROBER = Symbol.for('@leyyo/file-probe/prober');

/** What `fileProber.sniff` of `@leyyo/file-probe` answers. */
interface ContentSniff {
  readonly detected: string;
  readonly isMatch: boolean;
}

/** The part of `fileProber` of `@leyyo/file-probe` the server calls. */
interface ContentSniffer {
  readonly headBytes: number;
  sniff(head: Uint8Array, declared: string | undefined): Promise<ContentSniff>;
}

/**
 * The check of the content of uploaded files against the media types of their field
 * (`@Upload({ types })`): the declared type of a file says nothing of its bytes, so a program sent
 * as `image/png` would pass on its word alone. With `@leyyo/file-probe` imported by the
 * application, the first bytes of every such file are read (`fileProber.sniff`) and a file whose
 * content contradicts its declared type is refused (server-t551); without it, every route with
 * `types` is warned of once at mount (server-t552).
 */
export interface UploadContent {
  /**
   * Whether the content of uploads is checked: `@leyyo/file-probe` is imported, so its
   * `fileProber` is on `globalThis`.
   */
  readonly isChecked: boolean;
  /**
   * Warns of a route whose upload fields have `types` when the content cannot be checked
   * (`leyyo.http.upload.content.unchecked`), once per route; nothing otherwise.
   * @param sources - The field sources of the route's input.
   * @param route - The route, `GET /path`, for the warning.
   * @param target - The handler, so `@Suppress` can silence the warning.
   */
  warnUnchecked(
    sources: readonly FieldSource[] | undefined,
    route: string,
    target: WarningTarget,
  ): void;
  /**
   * The error of the first file of an upload field with `types` whose content contradicts its
   * declared type (`UploadContentMismatchError`, with `declared` and `detected`), or of a file whose first
   * bytes could not be read; `undefined` when every file fits or nothing can check them. A file
   * whose declared type or size its field refuses is left to the checks of the declared values.
   */
  refusalOf(sources: readonly FieldSource[], request: HttpRequest): Promise<BaseError | undefined>;
}

class UploadContentImpl implements UploadContent {
  get isChecked(): boolean {
    return this._sniffer() !== undefined;
  }

  warnUnchecked(
    sources: readonly FieldSource[] | undefined,
    route: string,
    target: WarningTarget,
  ): void {
    if (this.isChecked) {
      return;
    }
    const fields = (sources ?? [])
      .filter((s) => s.source === 'upload' && s.types !== undefined && s.types.length > 0)
      .map((s) => s.field);
    if (fields.length === 0) {
      return;
    }
    developerWarnings.warn(
      'leyyo.http.upload.content.unchecked',
      `${route} checks only the declared media type of its files (${fields.join(', ')})`,
      {
        route,
        fields,
        hint: 'The media type of a file is what its client declares; without a look at its bytes a program sent as image/png is taken as an image.',
        fix: "npm i @leyyo/file-probe\nimport '@leyyo/file-probe'; // once, in the application: the server then reads the first bytes of each file",
      },
      target,
    );
  }

  async refusalOf(
    sources: readonly FieldSource[],
    request: HttpRequest,
  ): Promise<BaseError | undefined> {
    const sniffer = this._sniffer();
    if (sniffer === undefined) {
      return undefined;
    }
    for (const source of sources) {
      const types = source.types;
      if (source.source !== 'upload' || types === undefined || types.length === 0) {
        continue;
      }
      for (const file of request.files[source.key] ?? ([] as readonly HttpFile[])) {
        if (
          !types.includes(file.type) ||
          (source.maxSizeBytes !== undefined && file.size > source.maxSizeBytes)
        ) {
          // Refused on its declared values by `checkUploads`.
          continue;
        }
        let sniff: ContentSniff;
        try {
          sniff = await sniffer.sniff(await this._headOf(file, sniffer.headBytes), file.type);
        } catch (e) {
          return BaseError.cast(e);
        }
        if (!sniff.isMatch) {
          return new UploadContentMismatchError({
            field: source.field,
            declared: file.type,
            detected: sniff.detected,
          });
        }
      }
    }
    return undefined;
  }

  /** `fileProber` of `@leyyo/file-probe` when the application imported it. */
  private _sniffer(): ContentSniffer | undefined {
    const found = (globalThis as Record<symbol, unknown>)[FILE_PROBER] as
      Partial<ContentSniffer> | undefined;
    return typeof found?.sniff === 'function' && typeof found.headBytes === 'number'
      ? (found as ContentSniffer)
      : undefined;
  }

  /** The first `limitBytes` of a file, or all of it when it is smaller; the rest is never read. */
  private async _headOf(file: HttpFile, limitBytes: number): Promise<Uint8Array> {
    const reader = file.stream().getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      while (size < limitBytes) {
        const step = await reader.read();
        if (step.done) {
          break;
        }
        parts.push(step.value);
        size += step.value.length;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const head = Buffer.concat(parts);
    return head.length > limitBytes ? head.subarray(0, limitBytes) : head;
  }
}

/** The check of the content of uploaded files against `@Upload({ types })`. */
export const uploadContent: UploadContent = new UploadContentImpl();
