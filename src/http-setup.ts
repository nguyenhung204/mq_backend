import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { applyCsrfOriginCheck } from './config/csrf-origin';

/** The subset of the Nest/Express app the HTTP setup touches. */
export interface HttpApp {
  use: (...args: never[]) => unknown;
  setGlobalPrefix: (prefix: string) => unknown;
  enableCors: (opts: { origin: string[]; credentials: boolean }) => unknown;
  useGlobalPipes: (...pipes: ValidationPipe[]) => unknown;
}

/**
 * Cookie parsing, API prefix, CORS, the CSRF Origin check (N11) and the
 * global validation pipe, in the order that matters: cookieParser first
 * (the CSRF check reads req.cookies), CSRF after CORS and before any route.
 * Extracted from main.ts so the wiring is testable behaviourally.
 */
export function configureHttp(
  app: HttpApp,
  opts: {
    corsOrigins: string[];
    nodeEnv: string | undefined;
    csrfEnv: string | undefined;
    logger: { warn: (obj: object, msg: string) => void };
  },
): void {
  app.use(cookieParser() as never);
  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: opts.corsOrigins, credentials: true });
  applyCsrfOriginCheck(
    app as never,
    opts.csrfEnv,
    opts.nodeEnv,
    opts.corsOrigins,
    opts.logger,
  );
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}
