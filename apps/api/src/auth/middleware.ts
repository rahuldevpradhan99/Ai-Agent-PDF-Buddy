import type { NextFunction, Request, Response } from 'express';
import type { UserPublic } from '@docbuddy/shared';
import { AppConfig } from '../config/env.js';
import { Repository } from '../db/repositories.js';
import { hashSessionToken } from './crypto.js';

export const SESSION_COOKIE_NAME = 'docvault_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export interface AuthenticatedRequest extends Request {
  user?: UserPublic;
  sessionTokenHash?: string;
}

export function setSessionCookie(res: Response, rawToken: string, config: AppConfig, isHttps = false): void {
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || isHttps,
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: Response, config: AppConfig, isHttps = false): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || isHttps,
    path: '/',
  });
}

export function isRequestHttps(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') {
    return true;
  }
  return Boolean(req.secure);
}

export function computeSessionExpiryIso(): string {
  return new Date(Date.now() + SESSION_TTL_MS).toISOString();
}

export function createRequireAuth(repo: Repository, config: AppConfig) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const rawToken = typeof rawCookie === 'string' && rawCookie ? rawCookie : bearer;

    if (!rawToken) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const tokenHash = hashSessionToken(rawToken, config.sessionSecret);
    const user = repo.findUserBySessionTokenHash(tokenHash);
    if (!user) {
      clearSessionCookie(res, config, isRequestHttps(req));
      res.status(401).json({ error: 'Session expired or invalid' });
      return;
    }

    req.user = user;
    req.sessionTokenHash = tokenHash;
    next();
  };
}
