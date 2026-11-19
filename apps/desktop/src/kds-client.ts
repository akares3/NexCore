import http from 'node:http';
import type { LanKdsEvent } from './lan-hub.js';

export interface KdsOfflineClientOptions {
  baseUrl: string;
  deviceToken: string;
  station?: 'bar' | 'kitchen';
}

/**
 * Offline-resilient KDS terminal client speaking to `BranchLanHub` via authenticated
 * SSE streaming (`connect`) and monotonic sequence catch-up (`reconnect` / `pollMissedEvents`).
 */
export class KdsOfflineClient {
  private readonly baseUrl: string;
  private readonly deviceToken: string;
  private readonly station?: 'bar' | 'kitchen';
  private readonly seenEventIds = new Set<string>();
  public readonly receivedEvents: LanKdsEvent[] = [];
  private lastSeq = 0;
  private activeRequest: http.ClientRequest | null = null;
  private activeResponse: http.IncomingMessage | null = null;

  constructor(options: KdsOfflineClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.deviceToken = options.deviceToken;
    this.station = options.station;
  }

  public getLastSeq(): number {
    return this.lastSeq;
  }

  private recordEvent(ev: LanKdsEvent): void {
    if (this.seenEventIds.has(ev.event_id)) {
      return;
    }
    this.seenEventIds.add(ev.event_id);
    this.receivedEvents.push(ev);
    if (ev.seq > this.lastSeq) {
      this.lastSeq = ev.seq;
    }
  }

  /**
   * Opens a persistent authenticated SSE stream starting at `after_seq = this.lastSeq`.
   */
  public connect(): Promise<void> {
    if (this.activeRequest) {
      return Promise.resolve();
    }

    const url = new URL(`${this.baseUrl}/lan/kds/stream`);
    url.searchParams.set('after_seq', String(this.lastSeq));
    if (this.station) {
      url.searchParams.set('station', this.station);
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        url,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.deviceToken}`,
            Accept: 'text/event-stream',
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            this.activeRequest = null;
            reject(new Error(`KDS stream rejected with HTTP ${res.statusCode ?? 0}`));
            return;
          }

          this.activeResponse = res;
          let buffer = '';

          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buffer += chunk;
            let boundaryIdx = buffer.indexOf('\n\n');
            while (boundaryIdx !== -1) {
              const block = buffer.slice(0, boundaryIdx);
              buffer = buffer.slice(boundaryIdx + 2);

              const dataLine = block
                .split('\n')
                .find((line) => line.startsWith('data:'));
              if (dataLine) {
                const jsonStr = dataLine.slice('data:'.length).trim();
                if (jsonStr) {
                  const ev = JSON.parse(jsonStr) as LanKdsEvent;
                  this.recordEvent(ev);
                }
              }

              boundaryIdx = buffer.indexOf('\n\n');
            }
          });

          res.on('close', () => {
            this.activeResponse = null;
            this.activeRequest = null;
          });

          resolve();
        },
      );

      this.activeRequest = req;
      req.on('error', (err) => {
        this.activeRequest = null;
        this.activeResponse = null;
        reject(err);
      });
      req.end();
    });
  }

  /**
   * Pulls any missed events synchronously via authenticated catch-up REST endpoint.
   */
  public async pollMissedEvents(): Promise<LanKdsEvent[]> {
    const url = new URL(`${this.baseUrl}/lan/kds/events`);
    url.searchParams.set('after_seq', String(this.lastSeq));
    if (this.station) {
      url.searchParams.set('station', this.station);
    }

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.deviceToken}`,
      },
    });
    if (!res.ok) {
      throw new Error(`KDS catch-up poll failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as { ok: boolean; events?: LanKdsEvent[] };
    const newlyRecorded: LanKdsEvent[] = [];
    for (const ev of json.events ?? []) {
      if (!this.seenEventIds.has(ev.event_id)) {
        this.recordEvent(ev);
        newlyRecorded.push(ev);
      }
    }
    return newlyRecorded;
  }

  public disconnect(): void {
    if (this.activeResponse) {
      this.activeResponse.destroy();
      this.activeResponse = null;
    }
    if (this.activeRequest) {
      this.activeRequest.destroy();
      this.activeRequest = null;
    }
  }

  /**
   * Reconnects after offline disconnection, catches up missed events, and resumes live streaming.
   */
  public async reconnect(): Promise<LanKdsEvent[]> {
    this.disconnect();
    const missed = await this.pollMissedEvents();
    await this.connect();
    return missed;
  }
}
