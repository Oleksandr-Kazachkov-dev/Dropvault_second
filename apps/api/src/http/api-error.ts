import { HttpException } from '@nestjs/common';

/** An error the client may see: a stable machine-readable code plus a safe message. */
export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
  ) {
    super(message, status);
  }
}
