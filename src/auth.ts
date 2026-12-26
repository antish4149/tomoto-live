import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';
export interface Actor { sub: string; role: Role }

declare module '@fastify/jwt' {
  interface FastifyJWT { payload: Actor; user: Actor }
}

/** Route guard: valid JWT and one of the allowed roles. */
export const allow = (...roles: Role[]) => async (req: FastifyRequest) => {
  try {
    await req.jwtVerify();
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
  }
  if (!roles.includes(req.user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Your role cannot do this');
  }
};
