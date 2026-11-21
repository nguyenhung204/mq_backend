import { INestApplication } from '@nestjs/common';
import { AddressInfo } from 'net';

/**
 * Starts the app on 127.0.0.1 with an OS-chosen port and returns its base URL, for supertest.
 *
 * Why not `request(app.getHttpServer())`: supertest listens on `::` (port 0) and then calls http://127.0.0.1:<port>. On macOS a
 * server bound to 127.0.0.1 only can hold the SAME port number as a `::` server, and a client of 127.0.0.1 reaches the more
 * specific one: any other process on the machine (another jest worker, a dev server, a reviewer's app) that happened to bind
 * that port on 127.0.0.1 answered instead, with ITS 404 / 400 (seen as a different failure per run in this suite). Binding our own
 * app to 127.0.0.1 makes the kernel pick a port that is free there, and the same address is the one the client uses.
 */
export async function listenLoopback(app: INestApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}
