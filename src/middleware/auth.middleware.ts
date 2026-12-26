import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User, { IUser } from '../models/User';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';

export interface AuthRequest extends Request {
  user?: IUser;
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  let decoded: { id: string };
  try {
    decoded = jwt.verify(token ?? '', JWT_SECRET) as { id: string };
  } catch {
    return res.status(401).send({ error: 'Please authenticate.' });
  }

  try {
    const user = await User.findById(decoded.id);
    if (!user) {
      return res.status(401).send({ error: 'Please authenticate.' });
    }
    req.user = user;
  } catch (error) {
    // Not a 401: the frontend signs the user out on 401, and a database failure says nothing about the login.
    return next(error);
  }
  next();
};


export const authorize = (roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).send({ error: 'Access denied.' });
    }
    next();
  };
};

import Role from '../models/Role';
import { createTtlCache } from '../utils/ttl-cache';

// Roles change rarely; caching avoids a DB round trip on every permission-gated
// request (this middleware runs on most protected routes).
const getCachedRoles = createTtlCache(() => Role.find(), 60_000);

export const requirePermission = (permission: string) => {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).send({ error: 'Please authenticate.' });
      }

      // Super admin always has access
      if (req.user.role === 'super_admin') {
        return next();
      }

      const roles = await getCachedRoles();
      const role = roles.find((r) => r.slug === req.user!.role) ?? null;

      if (!role) {
        return res.status(403).send({ error: 'Role not found.' });
      }

      // Check if permission exists and is true
      // We use 'any' here because permissions is a Map/Object in the schema
      const permissions = role.permissions as any;
      
      if (!permissions || !permissions[permission]) {
        return res.status(403).send({ error: 'Insufficient permissions.' });
      }

      next();
    } catch (error) {
      console.error('Permission check error:', error);
      res.status(500).send({ error: 'Internal server error checking permissions.' });
    }
  };
};

// Read-only Internal Audit access: auditors pass on GET only, everyone else needs the permission.
export const requirePermissionOrAuditorRead = (permission: string) => {
  const check = requirePermission(permission);
  return (req: AuthRequest, res: Response, next: NextFunction) =>
    req.user?.role === 'auditor' && req.method === 'GET' ? next() : check(req, res, next);
};
