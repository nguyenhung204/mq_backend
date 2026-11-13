import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import {
  createCsrfOriginMiddleware,
  parseCsrfOriginCheck,
} from './config/csrf-origin';
import { applyTrustProxy } from './config/trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);

  const config = app.get(ConfigService);

  // N5: default false; set TRUST_PROXY=<hops> behind a reverse proxy so
  // req.ip (throttler, audit) is the client, not the proxy.
  applyTrustProxy(
    app,
    process.env.TRUST_PROXY,
    config.get<string>('nodeEnv'),
    logger,
  );

  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  const corsOrigins = config.get<string[]>('corsOrigins') ?? [];
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });
  // N11: Origin/Referer check for cookie-authenticated mutating requests.
  if (
    parseCsrfOriginCheck(process.env.CSRF_ORIGIN_CHECK, config.get<string>('nodeEnv'))
  ) {
    app.use(
      createCsrfOriginMiddleware(corsOrigins, (req) =>
        logger.warn(
          { method: req.method, path: req.originalUrl, origin: req.headers.origin },
          'CSRF origin check rejected a cookie-authenticated request',
        ),
      ),
    );
  }
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerEnabled = config.get<boolean>('enableSwagger') === true;
  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('MQ Backend API')
      .setDescription('MQ Shopping backend')
      .setVersion('1.0.0')
      .addCookieAuth('access_token')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  const port = config.get<number>('port') ?? 3000;
  await app.listen(port);
  logger.log(
    {
      port,
      env: config.get<string>('nodeEnv'),
      swagger: swaggerEnabled,
    },
    `MQ Backend ready on :${port}`,
  );
}

bootstrap();
