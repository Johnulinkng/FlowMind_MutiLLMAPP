import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  OnApplicationBootstrap,
  UnauthorizedException
} from "@nestjs/common";
import type { UserProfile } from "@flowmind/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import * as crypto from "node:crypto";
import * as bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";

import { env } from "../../common/env";
import { StoreService, type StoredUser } from "../storage/store.service";

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const JWT_SECRET = new TextEncoder().encode(env.SESSION_SECRET);

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  constructor(private readonly store: StoreService) { }

  async onApplicationBootstrap() {
    if (!env.bootstrapAdmin) {
      return;
    }

    const existing = await this.store.findUserByIdentifier({
      email: env.bootstrapAdmin.email,
      phone: null
    });

    if (existing) {
      return;
    }

    const passwordRecord = await this.hashPassword(env.bootstrapAdmin.password);
    await this.store.createUser({
      id: createId("user"),
      email: env.bootstrapAdmin.email,
      phone: env.bootstrapAdmin.phone || undefined,
      displayName: env.bootstrapAdmin.displayName,
      role: "admin",
      orgId: "system",
      passwordSalt: passwordRecord.salt,
      passwordHash: passwordRecord.hash,
      createdAt: new Date().toISOString(),
      lastLoginAt: null
    });
  }

  getAllowRegistration() {
    return env.allowRegistration;
  }

  async register(body: { displayName?: string; identifier?: string; password?: string; orgId?: string }) {
    if (!env.allowRegistration) {
      throw new ForbiddenException("Registration is disabled.");
    }

    const displayName = String(body.displayName || "").trim();
    if (!displayName) {
      throw new BadRequestException("Display name is required.");
    }

    const identifier = this.normalizeIdentifier(body.identifier);
    const existing = await this.store.findUserByIdentifier(identifier);
    if (existing) {
      throw new ConflictException("That email address or phone number already exists.");
    }

    const passwordRecord = await this.hashPassword(body.password);
    const user: StoredUser = {
      id: createId("user"),
      email: identifier.email || undefined,
      phone: identifier.phone || undefined,
      displayName,
      role: "user",
      orgId: body.orgId || "default",
      passwordSalt: passwordRecord.salt,
      passwordHash: passwordRecord.hash,
      createdAt: new Date().toISOString(),
      lastLoginAt: null
    };

    try {
      await this.store.createUser(user);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException("That email address or phone number already exists.");
      }

      throw error;
    }

    return {
      ok: true,
      message: "Registration completed."
    };
  }

  async login(body: { identifier?: string; password?: string }, reply: FastifyReply) {
    const identifier = this.normalizeIdentifier(body.identifier);
    const password = String(body.password || "");
    const user = await this.store.findUserByIdentifier(identifier);

    if (!user || !(await this.verifyPassword(password, user.passwordHash))) {
      throw new UnauthorizedException("Invalid account or password.");
    }

    const lastLoginAt = new Date().toISOString();
    await this.store.updateUser(user.id, { lastLoginAt });
    const freshUser = await this.store.findUserById(user.id);

    if (!freshUser) {
      throw new UnauthorizedException("Unable to load the current user.");
    }

    const token = await this.createSessionToken(freshUser);
    this.setSessionCookie(reply, token);

    return {
      ok: true,
      user: this.sanitizeUser(freshUser)
    };
  }

  logout(reply: FastifyReply) {
    const opts = this.getCookieOptions();
    // Clear current cookie
    reply.clearCookie("fm_session_v2", opts);
    // Clear legacy cookie name so ghost cookies from old deploys don't linger
    reply.clearCookie("fm_session", opts);

    return {
      ok: true
    };
  }


  async getSession(request: FastifyRequest) {
    const user = await this.getCurrentUser(request);

    return {
      user: this.sanitizeUser(user),
      storageMode: this.store.mode
    };
  }

  async getCurrentUser(request: FastifyRequest) {
    const token = request.cookies?.fm_session_v2;
    if (!token) {
      return null;
    }
    const payload = await this.verifySessionToken(token);

    if (!payload?.uid) {
      return null;
    }

    return this.store.findUserById(payload.uid);
  }

  async requireUser(request: FastifyRequest) {
    const user = await this.getCurrentUser(request);

    if (!user) {
      throw new UnauthorizedException("Please sign in first.");
    }

    return user;
  }

  async requireAuth(request: FastifyRequest) {
    const user = await this.requireUser(request);
    // Attach orgId to the request context implicitly or explicitly if needed by other components
    // For now we return the user and its isolated orgId
    if (!user.orgId) {
      throw new ForbiddenException("Invalid tenant assignment.");
    }
    return user;
  }

  async requireAdmin(request: FastifyRequest) {
    const user = await this.requireUser(request);

    if (user.role !== "admin") {
      throw new ForbiddenException("Administrator access is required.");
    }

    return user;
  }

  sanitizeUser(user: StoredUser | null): UserProfile | null {
    if (!user) {
      return null;
    }

    return {
      id: user.id,
      displayName: user.displayName,
      email: user.email || "",
      phone: user.phone || "",
      role: user.role,
      orgId: user.orgId,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt || null
    };
  }

  private normalizeIdentifier(value: string | undefined) {
    const raw = String(value || "").trim();
    if (!raw) {
      throw new BadRequestException("Please enter an email address or mainland China phone number.");
    }

    const email = raw.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { email, phone: null };
    }

    const digits = raw.replace(/\s+/g, "").replace(/^\+?86/, "");
    if (/^1[3-9]\d{9}$/.test(digits)) {
      return { email: null, phone: digits };
    }

    throw new BadRequestException(
      "The account identifier must be an email address or mainland China phone number."
    );
  }

  private async hashPassword(password: string | undefined): Promise<{ salt: string, hash: string }> {
    const secret = String(password || "");
    if (secret.length < 8) {
      throw new BadRequestException("Password must be at least 8 characters.");
    }

    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(secret, salt);
    return { salt, hash };
  }

  private async verifyPassword(password: string, hash: string) {
    return bcrypt.compare(String(password || ""), hash);
  }

  private async createSessionToken(user: StoredUser) {
    const jwt = await new SignJWT({
      uid: user.id,
      role: user.role,
      orgId: user.orgId,
      name: user.displayName
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_TTL_MS / 1000)
      .sign(JWT_SECRET);

    return jwt;
  }

  private async verifySessionToken(token: string) {
    try {
      const { payload } = await jwtVerify(token, JWT_SECRET, {
        algorithms: ["HS256"],
      });

      return payload as {
        uid?: string;
        orgId?: string;
        role?: string;
        exp?: number;
      };
    } catch {
      return null;
    }
  }

  private setSessionCookie(reply: FastifyReply, token: string) {
    reply.setCookie("fm_session_v2", token, {
      ...this.getCookieOptions(),
      maxAge: Math.floor(SESSION_TTL_MS / 1000)
    });
  }

  private getCookieOptions() {
    return {
      path: "/",
      httpOnly: true,
      secure: env.secureCookies,
      sameSite: env.FLOWMIND_COOKIE_SAME_SITE,
      domain: env.cookieDomain
    } as const;
  }
}

function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function isDuplicateKeyError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === 11000);
}
