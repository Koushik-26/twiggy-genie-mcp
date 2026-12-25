import type { Request, Response, NextFunction } from "express";
import { authenticateBearerToken, type UserProfile } from "../services/authService.js";
import { AppError } from "../services/errors.js";

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      throw new AppError(401, "UNAUTHORIZED", "Missing Authorization: Bearer <token> header.");
    }
    req.user = await authenticateBearerToken(token);
    req.bearerToken = token;
    next();
  } catch (err) {
    next(err);
  }
}
