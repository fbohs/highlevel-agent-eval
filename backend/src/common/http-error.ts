import { HttpException } from '@nestjs/common';

export interface HttpErrorShape {
  statusCode: number;
  message: string;
}

// Null when the error is not an HttpException, so the caller can decide
// whether that is worth logging rather than reporting a guessed status.
export function describeHttpError(error: unknown): HttpErrorShape | null {
  if (!(error instanceof HttpException)) return null;

  const body = error.getResponse();
  const message =
    typeof body === 'string'
      ? body
      : ((body as { message?: string }).message ?? error.message);

  return { statusCode: error.getStatus(), message };
}
