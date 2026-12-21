import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthenticatedPrincipal {
  uid: string;
  email?: string;
  name?: string;
  authType: 'firebase' | 'api_key';
}

export interface AuthRequest extends Request {
  user?: AuthenticatedPrincipal;
}

export function getMachineUserIdentity(callerLabel?: string): AuthenticatedPrincipal {
  const uid = (process.env.GROUNDING_LAB_MACHINE_UID || 'machine:grounding-lab').trim();
  const email = (
    process.env.GROUNDING_LAB_MACHINE_EMAIL || 'machine@grounding-lab.local'
  ).trim();
  const name = (callerLabel || process.env.GROUNDING_LAB_MACHINE_NAME || 'Machine Controller').trim();
  return {
    uid,
    email,
    name,
    authType: 'api_key',
  };
}

export function isMachineApiKeyConfigured(): boolean {
  return Boolean((process.env.GROUNDING_LAB_API_KEY || '').trim());
}

export function isHistoryAuthRequired(): boolean {
  return (process.env.REQUIRE_AUTH_FOR_HISTORY || '').trim().toLowerCase() === 'true';
}

export function resolveWorkspacePrincipal(
  req: AuthRequest,
  fallbackLabel = 'workspace:default'
): AuthenticatedPrincipal | null {
  if (req.user) {
    return req.user;
  }
  if (isHistoryAuthRequired()) {
    return null;
  }
  return getMachineUserIdentity(fallbackLabel);
}

function constantTimeEquals(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function extractApiKeyFromRequest(req: Request): string | null {
  const headerVal = req.headers['x-api-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  if (Array.isArray(headerVal) && headerVal[0]?.trim()) {
    return headerVal[0].trim();
  }
  return null;
}

function getCallerLabel(req: Request): string | undefined {
  const raw = req.headers['x-caller-id'] || req.headers['x-service-name'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val === 'string' && val.trim()) {
    return val.trim().slice(0, 64);
  }
  return undefined;
}

function verifyMachineApiKey(req: Request): 'valid' | 'invalid' | 'absent' | 'unconfigured' {
  const providedKey = extractApiKeyFromRequest(req);
  const configuredKey = (process.env.GROUNDING_LAB_API_KEY || '').trim();

  if (!providedKey) {
    return 'absent';
  }
  if (!configuredKey) {
    return 'unconfigured';
  }
  return constantTimeEquals(providedKey, configuredKey) ? 'valid' : 'invalid';
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const apiKeyStatus = verifyMachineApiKey(req);
  if (apiKeyStatus === 'valid') {
    req.user = getMachineUserIdentity(getCallerLabel(req));
    return next();
  }
  if (apiKeyStatus === 'invalid') {
    return res.status(401).json({ error: 'Unauthorized: Invalid X-API-Key' });
  }
  if (apiKeyStatus === 'unconfigured') {
    return res
      .status(401)
      .json({ error: 'Unauthorized: GROUNDING_LAB_API_KEY is not configured on the server' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing Firebase Bearer token or X-API-Key' });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = {
      uid: decodedToken.uid,
      email: decodedToken.email,
      name: decodedToken.name,
      authType: 'firebase',
    };
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }
};

export const optionalAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const apiKeyStatus = verifyMachineApiKey(req);
  if (apiKeyStatus === 'valid') {
    req.user = getMachineUserIdentity(getCallerLabel(req));
    return next();
  }
  if (apiKeyStatus === 'invalid') {
    return res.status(401).json({ error: 'Unauthorized: Invalid X-API-Key' });
  }
  if (apiKeyStatus === 'unconfigured') {
    return res
      .status(401)
      .json({ error: 'Unauthorized: GROUNDING_LAB_API_KEY is not configured on the server' });
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    try {
      const decodedToken = await adminAuth.verifyIdToken(token);
      req.user = {
        uid: decodedToken.uid,
        email: decodedToken.email,
        name: decodedToken.name,
        authType: 'firebase',
      };
    } catch {
      // Ignore invalid bearer token on optional routes
    }
  }
  next();
};
