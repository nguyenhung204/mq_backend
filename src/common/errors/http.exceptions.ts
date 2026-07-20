import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';

export class AppHttpException extends HttpException {
  constructor(
    status: number,
    public readonly code: string,
    message: string,
  ) {
    super({ code, message }, status);
  }
}

export function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}

export function badRequest(code: string, message: string): BadRequestException {
  return new BadRequestException({ code, message });
}

export function unauthorized(code: string, message: string): UnauthorizedException {
  return new UnauthorizedException({ code, message });
}

export function forbidden(code: string, message: string): ForbiddenException {
  return new ForbiddenException({ code, message });
}
