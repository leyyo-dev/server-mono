import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Controller, ErrorFilter } from '@leyyo/server';

describe('server decorators typed by their target', () => {
  test('[server-t778] @Controller on a method and @ErrorFilter on a field do not compile and is refused when the class is defined (nvl-1039)', () => {
    @Controller({ path: '/bikes' })
    class BikesController {
      list(): string[] {
        return [];
      }
    }
    assert.equal(typeof BikesController, 'function');
    assert.throws(() => {
      class Wrong {
        // @ts-expect-error -- a controller is a class decorator
        @Controller()
        run(): string {
          return 'x';
        }
      }
      return Wrong;
    });
    assert.throws(() => {
      class Wrong {
        // @ts-expect-error -- error filters are set on a class or a method
        @ErrorFilter()
        count = 0;
      }
      return Wrong;
    });
  });
});
