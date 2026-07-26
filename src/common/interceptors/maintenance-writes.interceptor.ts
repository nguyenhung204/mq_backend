import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, from, mergeMap } from 'rxjs';
import { RedisKeys } from '../constants/redis-keys';
import { MaintenanceModeException } from '../errors/domain.exceptions';
import { RedisService } from '../../infra/redis/redis.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class MaintenanceWritesInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ method: string }>();
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return next.handle();
    }

    return from(this.redis.get(RedisKeys.maintenanceWrites)).pipe(
      mergeMap((enabled) => {
        if (enabled) {
          throw new MaintenanceModeException();
        }
        return next.handle();
      }),
    );
  }
}
