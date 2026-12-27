import type { FastifyInstance } from 'fastify';

export class AppError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

/** Every error leaves the API as { error: { code, message } }. */
export function registerErrors(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    const status = err.validation ? 400 : err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const code = err instanceof AppError ? err.code
      : err.validation ? 'VALIDATION_ERROR'
      : status === 429 ? 'RATE_LIMITED'
      : status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR';
    const message = status >= 500 ? 'Something went wrong' : err.message;
    reply.status(status).send({ error: { code, message } });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
}
