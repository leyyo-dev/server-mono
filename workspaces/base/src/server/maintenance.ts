import { type AnyClass, config, getFqn, hub, logger, systemInfo, testResets } from '@leyyo/core';
import type { HttpMethod } from '@leyyo/common-http';
import { MaintenanceConfig } from '../config/maintenance.config.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A maintenance command, sent down by the central application on `http.maintenance-on` and
 * `http.maintenance-off`: it names the routes by their fields; a field left out matches every
 * route. Leyyo's own routes (a controller whose FQN starts with `leyyo.`: the probes, the metrics)
 * are never turned off.
 */
export interface HttpMaintenanceCommand {
  /** The service; every service without it. */
  readonly service?: string;
  /** One pod of the service; every pod without it. */
  readonly pod?: string;
  /** The controller: its FQN, or its class name without one. */
  readonly controller?: string;
  /** The method of the route. */
  readonly method?: HttpMethod;
  /** The path template of the route, context path included: `/orders-api/orders/:orderId`. */
  readonly path?: string;
  /** Why, in a few words; it goes into the answer's params. */
  readonly reason?: string;
  /**
   * When it ends, ISO 8601; the route is on again from then on, and `Retry-After` tells it.
   * @see ISO 8601
   */
  readonly until?: string;
  /** Who sent it. */
  readonly by?: string;
  /**
   * The HTML page a `@Render` route answers while it is off (`@leyyo/server-render`), as the
   * central application wrote it; never in a JSON answer or in the error's params.
   */
  readonly page?: string;
}

/** A route as the maintenance sees it. */
export interface MaintenanceRoute {
  readonly method: HttpMethod;
  /** The path template, context path included. */
  readonly path: string;
  /** The class that serves it; a route without one is the application's. */
  readonly owner?: AnyClass;
}

/** Turns routes off and on again from the hub (`docs/hooks.md` of leyyo/common-mono). */
export interface HttpMaintenance {
  /** The commands that hold now, in the order they came. */
  readonly commands: readonly HttpMaintenanceCommand[];
  /** The command that holds the route off now, when one does. */
  find(route: MaintenanceRoute): HttpMaintenanceCommand | undefined;
  /** Applies a command as the hub does: `on` turns routes off, `off` lifts it. Only for tests. */
  $testApply(change: 'on' | 'off', command: HttpMaintenanceCommand): void;
  /** Forgets the commands. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('Maintenance'));

const FIELDS = ['service', 'pod', 'controller', 'method', 'path', 'reason', 'until', 'by', 'page'];

/** The most commands kept at once; the oldest goes when a new one would pass it. */
const MAX_COMMANDS = 1_000;

/** The largest `page` a command may carry, in characters; a bigger one refuses the command. */
const MAX_PAGE_LENGTH = 64 * 1024;

class HttpMaintenanceImpl implements HttpMaintenance {
  private _commands: HttpMaintenanceCommand[] = [];

  get commands(): readonly HttpMaintenanceCommand[] {
    return this._commands;
  }

  find(route: MaintenanceRoute): HttpMaintenanceCommand | undefined {
    if (this._commands.length === 0) {
      return undefined;
    }
    const fqn = route.owner === undefined ? undefined : (getFqn(route.owner) ?? route.owner.name);
    if (fqn?.startsWith('leyyo.') === true) {
      return undefined;
    }
    const now = Date.now();
    return this._commands.find(
      (c) =>
        (c.until === undefined || Date.parse(c.until) > now) &&
        (c.controller === undefined || c.controller === fqn) &&
        (c.method === undefined || c.method === route.method) &&
        (c.path === undefined || c.path === route.path),
    );
  }

  /** Applies a command of the hub. */
  apply(change: 'on' | 'off', data: unknown): void {
    const command = this._commandOf(data);
    if (command === undefined) {
      log.warn('a maintenance command of the hub with a wrong shape is skipped', { change });
      return;
    }
    if (
      (command.service !== undefined && command.service !== systemInfo.serviceName) ||
      (command.pod !== undefined && command.pod !== systemInfo.instance)
    ) {
      return;
    }
    if (change === 'on') {
      // Commands come from outside: those whose end passed are dropped, and at most MAX_COMMANDS
      // stay, so the list never grows with the commands sent over the life of the process.
      const now = Date.now();
      this._commands = this._commands.filter(
        (c) => c.until === undefined || Date.parse(c.until) > now,
      );
      this._commands.push(command);
      if (this._commands.length > MAX_COMMANDS) {
        const dropped = this._commands.length - MAX_COMMANDS;
        this._commands = this._commands.slice(dropped);
        log.warn('maintenance commands are at their limit; the oldest are dropped', {
          dropped,
          maxCommands: MAX_COMMANDS,
        });
      }
      const { page, ...shown } = command;
      log.info('routes are off for maintenance', {
        ...shown,
        ...(page === undefined ? {} : { pageLength: page.length }),
      });
      return;
    }
    // An `off` lifts every command it covers: each route field it names is the same there.
    const covers = (c: HttpMaintenanceCommand): boolean =>
      (['controller', 'method', 'path'] as const).every(
        (f) => command[f] === undefined || command[f] === c[f],
      );
    this._commands = this._commands.filter((c) => !covers(c));
    log.info('routes are on again after maintenance', { ...command });
  }

  /** Takes the commands that hold for the service at start. */
  applyAll(answer: unknown): void {
    const commands = (answer as { commands?: unknown } | undefined)?.commands;
    if (!Array.isArray(commands)) {
      return;
    }
    this._commands = [];
    for (const command of commands) {
      this.apply('on', command);
    }
  }

  $testApply(change: 'on' | 'off', command: HttpMaintenanceCommand): void {
    this.apply(change, command);
  }

  $testReset(): void {
    this._commands = [];
  }

  /** The command, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _commandOf(data: unknown): HttpMaintenanceCommand | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const value = data as Readonly<Record<string, unknown>>;
    const isText = FIELDS.every((f) => value[f] === undefined || typeof value[f] === 'string');
    const until = value['until'];
    const page = value['page'];
    const isPageSmall = typeof page !== 'string' || page.length <= MAX_PAGE_LENGTH;
    return isText &&
      isPageSmall &&
      (until === undefined || !Number.isNaN(Date.parse(until as string)))
      ? value
      : undefined;
  }
}

const httpMaintenanceImpl = new HttpMaintenanceImpl();

/** Turns routes off and on again from the hub: `httpMaintenance.find(route)`. */
export const httpMaintenance: HttpMaintenance = httpMaintenanceImpl;

const isOn = (): boolean => config.get(MaintenanceConfig).canSwitchFromHub;

// The area of the HTTP maintenance on the hub: the central application turns routes off and on
// again, every pod (`broadcast`); a pod takes the commands that hold at start.
hub.area({
  name: 'http-maintenance',
  channels: [
    {
      channel: 'http.maintenance-on',
      mode: 'broadcast',
      isOn,
      apply: (data) => {
        httpMaintenanceImpl.apply('on', data);
      },
    },
    {
      channel: 'http.maintenance-off',
      mode: 'broadcast',
      isOn,
      apply: (data) => {
        httpMaintenanceImpl.apply('off', data);
      },
    },
  ],
  resync: {
    channel: 'http.maintenances',
    isOn,
    request: () => ({
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      pod: systemInfo.instance,
    }),
    apply: (answer) => {
      httpMaintenanceImpl.applyAll(answer);
    },
  },
});

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.maintenance', () => {
  httpMaintenance.$testReset();
});
