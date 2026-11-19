import crypto from 'node:crypto';
import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { executeRegisteredAction, sha256Hex } from '@nexcore/core';

export type LanKdsEventType =
  | 'kds.ticket.created'
  | 'kds.ticket.superseded'
  | 'kds.ticket.voided'
  | 'kds.ticket.updated';

export interface LanKdsEvent {
  seq: number;
  event_id: string;
  event_type: LanKdsEventType;
  branch_id: string;
  station: 'bar' | 'kitchen';
  ticket_id: string;
  order_id: string;
  order_number: string;
  round_number: number;
  status: string;
  created_at: string;
}

export interface BranchLanHubOptions {
  db: DatabaseSync;
  branchId: string;
  host?: string;
  port?: number;
  pollIntervalMs?: number;
}

interface AuthenticatedDevice {
  id: string;
  branch_id: string;
  code: string;
  device_type: string;
  last_sequence_number: number;
}

interface SseSubscriber {
  deviceId: string;
  station: 'bar' | 'kitchen' | null;
  res: http.ServerResponse;
}

interface DbTicketRow {
  id: string;
  order_id: string;
  order_number: string;
  round_number: number;
  station: 'bar' | 'kitchen';
  status: string;
  created_at: string;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
  });
  res.end(raw);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on('error', reject);
  });
}

function mapTicketStatusToEventType(status: string): LanKdsEventType {
  if (status === 'superseded') return 'kds.ticket.superseded';
  if (status === 'voided') return 'kds.ticket.voided';
  return 'kds.ticket.updated';
}

/**
 * Offline Branch LAN Hub serving authenticated KDS ticket broadcasts (live SSE + seq catch-up)
 * and executing LAN device actions exclusively on the single Local Server SQLite DB (ADR-002).
 */
export class BranchLanHub {
  private readonly db: DatabaseSync;
  private readonly branchId: string;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly pollIntervalMs: number;
  private readonly trackedTickets = new Map<string, string>();
  private readonly eventLog: LanKdsEvent[] = [];
  private readonly subscribers = new Set<SseSubscriber>();
  private server: http.Server | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private nextSeq = 0;

  constructor(options: BranchLanHubOptions) {
    this.db = options.db;
    this.branchId = options.branchId;
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 0;
    this.pollIntervalMs = options.pollIntervalMs ?? 200;
  }

  public authenticateDevice(authHeader: string | undefined): AuthenticatedDevice | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const rawToken = authHeader.slice('Bearer '.length).trim();
    if (!rawToken) {
      return null;
    }

    const tokenHash = sha256Hex(rawToken);
    const activeDevices = this.db
      .prepare(
        `SELECT id, branch_id, code, device_type, device_token_hash, last_sequence_number
         FROM devices
         WHERE branch_id = ? AND is_active = 1`,
      )
      .all(this.branchId) as unknown as Array<
      AuthenticatedDevice & { device_token_hash: string }
    >;

    for (const dev of activeDevices) {
      if (timingSafeHexEqual(tokenHash, dev.device_token_hash)) {
        return {
          id: dev.id,
          branch_id: dev.branch_id,
          code: dev.code,
          device_type: dev.device_type,
          last_sequence_number: dev.last_sequence_number,
        };
      }
    }
    return null;
  }

  /**
   * Synchronizes `kds_tickets` changes from SQLite into the monotonic LAN event stream
   * and pushes new/superseded/voided events to live connected SSE KDS terminals.
   */
  public syncKdsStateFromDb(): LanKdsEvent[] {
    const rows = this.db
      .prepare(
        `SELECT kt.id, kt.order_id, kt.order_number, kt.round_number,
                kt.station, kt.status, kt.created_at
         FROM kds_tickets kt
         JOIN orders o ON o.id = kt.order_id
         WHERE o.branch_id = ?
         ORDER BY kt.created_at ASC, kt.round_number ASC, kt.rowid ASC`,
      )
      .all(this.branchId) as unknown as DbTicketRow[];

    const newlyEmitted: LanKdsEvent[] = [];

    for (const row of rows) {
      const prevStatus = this.trackedTickets.get(row.id);
      if (prevStatus === undefined) {
        this.trackedTickets.set(row.id, row.status);
        const createdSeq = ++this.nextSeq;
        const createdEvent: LanKdsEvent = {
          seq: createdSeq,
          event_id: `evt_kds_${row.id}_seq_${createdSeq}`,
          event_type:
            row.status === 'superseded' || row.status === 'voided'
              ? mapTicketStatusToEventType(row.status)
              : 'kds.ticket.created',
          branch_id: this.branchId,
          station: row.station,
          ticket_id: row.id,
          order_id: row.order_id,
          order_number: row.order_number,
          round_number: row.round_number,
          status: row.status,
          created_at: new Date().toISOString(),
        };
        this.eventLog.push(createdEvent);
        newlyEmitted.push(createdEvent);
      } else if (prevStatus !== row.status) {
        this.trackedTickets.set(row.id, row.status);
        const transitionSeq = ++this.nextSeq;
        const transitionEvent: LanKdsEvent = {
          seq: transitionSeq,
          event_id: `evt_kds_${row.id}_seq_${transitionSeq}`,
          event_type: mapTicketStatusToEventType(row.status),
          branch_id: this.branchId,
          station: row.station,
          ticket_id: row.id,
          order_id: row.order_id,
          order_number: row.order_number,
          round_number: row.round_number,
          status: row.status,
          created_at: new Date().toISOString(),
        };
        this.eventLog.push(transitionEvent);
        newlyEmitted.push(transitionEvent);
      }
    }

    if (newlyEmitted.length > 0) {
      this.db
        .prepare('UPDATE devices SET last_sequence_number = ? WHERE id = ?')
        .run(this.nextSeq, 'device_srv_br1');
      for (const ev of newlyEmitted) {
        this.broadcastToSubscribers(ev);
      }
    }

    return newlyEmitted;
  }

  public getEventsSince(afterSeq: number, station?: 'bar' | 'kitchen' | null): LanKdsEvent[] {
    return this.eventLog.filter(
      (ev) => ev.seq > afterSeq && (!station || ev.station === station),
    );
  }

  private broadcastToSubscribers(ev: LanKdsEvent): void {
    const chunk = `id: ${ev.seq}\nevent: kds\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const sub of this.subscribers) {
      if (sub.station && sub.station !== ev.station) {
        continue;
      }
      if (!sub.res.writableEnded) {
        sub.res.write(chunk);
      }
    }
  }

  private recordDeviceCursor(deviceId: string, events: LanKdsEvent[]): void {
    const last = events[events.length - 1];
    if (last) {
      this.db
        .prepare(
          `UPDATE devices
           SET last_sequence_number = MAX(last_sequence_number, ?)
           WHERE id = ?`,
        )
        .run(last.seq, deviceId);
    }
  }

  public start(): Promise<{ host: string; port: number }> {
    this.syncKdsStateFromDb();

    this.server = http.createServer((req, res) => {
      const authHeader =
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const device = this.authenticateDevice(authHeader);

      if (!device) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }

      const url = new URL(req.url ?? '/', `http://${this.host}:${this.requestedPort || 80}`);

      if (url.pathname === '/lan/health' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          branch_id: this.branchId,
          device_id: device.id,
          device_code: device.code,
          latest_seq: this.nextSeq,
        });
        return;
      }

      if (url.pathname === '/lan/kds/events' && req.method === 'GET') {
        this.syncKdsStateFromDb();
        const afterSeq = Number.parseInt(url.searchParams.get('after_seq') ?? '0', 10) || 0;
        const stationParam = url.searchParams.get('station');
        const station =
          stationParam === 'bar' || stationParam === 'kitchen' ? stationParam : null;
        const events = this.getEventsSince(afterSeq, station);
        this.recordDeviceCursor(device.id, events);
        sendJson(res, 200, {
          ok: true,
          branch_id: this.branchId,
          latest_seq: this.nextSeq,
          events,
        });
        return;
      }

      if (url.pathname === '/lan/kds/stream' && req.method === 'GET') {
        this.syncKdsStateFromDb();
        const afterSeq = Number.parseInt(url.searchParams.get('after_seq') ?? '0', 10) || 0;
        const stationParam = url.searchParams.get('station');
        const station =
          stationParam === 'bar' || stationParam === 'kitchen' ? stationParam : null;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`: connected device=${device.id}\n\n`);

        const sub: SseSubscriber = { deviceId: device.id, station, res };
        this.subscribers.add(sub);

        const missed = this.getEventsSince(afterSeq, station);
        for (const ev of missed) {
          res.write(`id: ${ev.seq}\nevent: kds\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        this.recordDeviceCursor(device.id, missed);

        req.on('close', () => {
          this.subscribers.delete(sub);
        });
        return;
      }

      if (url.pathname === '/lan/actions/execute' && req.method === 'POST') {
        void readJsonBody(req)
          .then((parsed) => {
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
              return;
            }
            const body = parsed as Record<string, unknown>;
            const actionName = body['action'];
            if (typeof actionName !== 'string' || !actionName) {
              sendJson(res, 400, { ok: false, error: 'Missing action name' });
              return;
            }
            const actorId = typeof body['actor_id'] === 'string' ? body['actor_id'] : null;
            const actorType =
              body['actor_type'] === 'user' ||
              body['actor_type'] === 'ai_agent' ||
              body['actor_type'] === 'system'
                ? body['actor_type']
                : 'user';
            const idempotencyKey =
              typeof body['idempotency_key'] === 'string' ? body['idempotency_key'] : undefined;
            const dryRun = body['dry_run'] === true;

            const result = executeRegisteredAction(actionName, body['payload'] ?? {}, {
              db: this.db,
              actorType,
              actorId,
              deviceId: device.id,
              idempotencyKey,
              dryRun,
            });
            this.syncKdsStateFromDb();
            sendJson(res, 200, result);
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            sendJson(res, msg.startsWith('RBAC_DENIED:') ? 403 : 400, { ok: false, error: msg });
          });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    });

    this.pollTimer = setInterval(() => {
      this.syncKdsStateFromDb();
    }, this.pollIntervalMs);
    this.pollTimer.unref();

    return new Promise((resolve, reject) => {
      if (!this.server) {
        reject(new Error('HTTP server not initialized'));
        return;
      }
      const srv = this.server;
      srv.on('error', reject);
      srv.listen(this.requestedPort, this.host, () => {
        const addr = srv.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        resolve({ host: this.host, port: boundPort });
      });
    });
  }

  public async stop(): Promise<void> {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const sub of this.subscribers) {
      if (!sub.res.writableEnded) {
        sub.res.end();
      }
    }
    this.subscribers.clear();

    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      srv.close(() => {
        resolve();
      });
    });
  }
}
