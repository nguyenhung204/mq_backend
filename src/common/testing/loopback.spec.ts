import 'reflect-metadata';
import * as http from 'http';
import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenLoopback } from './loopback';

@Controller('ping')
class PingController {
  @Get()
  ping() {
    return { who: 'this app' };
  }
}

/** The supertest helper binds the app to 127.0.0.1 so no other process can answer on the port the client calls (see loopback.ts). */
describe('listenLoopback', () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [PingController] }).compile();
    app = mod.createNestApplication();
    base = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
  });

  it('listens on IPv4 loopback only and answers on the URL it returns', async () => {
    const addr = app.getHttpServer().address() as { address: string; family: string; port: number };
    expect(addr.address).toBe('127.0.0.1');
    expect(base).toBe(`http://127.0.0.1:${addr.port}`);
    expect((await request(base).get('/ping')).body).toEqual({ who: 'this app' });
  });

  it('nobody else can take the same port on 127.0.0.1 (the old `::` bind could be shadowed by a 127.0.0.1-only server)', async () => {
    const port = Number(base.split(':').pop());
    const other = http.createServer((_q, r) => r.end('foreign'));
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      other.once('error', (e) => resolve(e as NodeJS.ErrnoException));
      other.listen(port, '127.0.0.1', () => resolve(null));
    });
    if (!err) other.close();
    expect(err?.code).toBe('EADDRINUSE');
  });
});
