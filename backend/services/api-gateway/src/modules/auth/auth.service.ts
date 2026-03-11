import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  OnModuleInit,
  UnauthorizedException
} from "@nestjs/common";
import type { UserProfile } from "@flowmind/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import * as crypto from "node:crypto";

import { env } from "../../common/env";
import { StoreService, type StoredUser } from "../storage/store.service";

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(private readonly store: StoreService) {}

  async onModuleInit() {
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

    const passwordRecord = this.hashPassword(env.bootstrapAdmin.password);
    await this.store.createUser({
      id: createId("user"),
      email: env.bootstrapAdmin.email,
      phone: env.bootstrapAdmin.phone || undefined,
      displayName: env.bootstrapAdmin.displayName,
      role: "admin",
      passwordSalt: passwordRecord.salt,
      passwordHash: passwordRecord.hash,
      createdAt: new Date().toISOString(),
      lastLoginAt: null
    });
  }

  getAllowRegistration() {
    return env.allowRegistration;
  }

  async register(body: { displayName?: string; identifier?: string; password?: string }) {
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

    const passwordRecord = this.hashPassword(body.password);
    const user: StoredUser = {
      id: createId("user"),
      email: identifier.email || undefined,
      phone: identifier.phone || undefined,
      displayName,
      role: "user",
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

    if (!user || !this.verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      throw new UnauthorizedException("Invalid account or password.");
    }

    const lastLoginAt = new Date().toISOString();
    await this.store.updateUser(user.id, { lastLoginAt });
    const freshUser = await this.store.findUserById(user.id);

    if (!freshUser) {
      throw new UnauthorizedException("Unable to load the current user.");
    }

    const token = this.createSessionToken(freshUser);
    this.setSessionCookie(reply, token);

    return {
      ok: true,
      user: this.sanitizeUser(freshUser)
    };
  }

  logout(reply: FastifyReply) {
    reply.clearCookie("flowmind_session", this.getCookieOptions());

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
    const token = request.cookies?.flowmind_session;
    const payload = this.verifySessionToken(token);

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

  private hashPassword(password: string | undefined, salt = crypto.randomBytes(16).toString("hex")) {
    const secret = String(password || "");
    if (secret.length < 8) {
      throw new BadRequestException("Password must be at least 8 characters.");
    }

    const hash = crypto.scryptSync(secret, salt, 64).toString("hex");
    return { salt, hash };
  }

  private verifyPassword(password: string, salt: string, hash: string) {
    const candidate = crypto.scryptSync(String(password || ""), salt, 64);
    const expected = Buffer.from(hash, "hex");

    return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
  }

  private createSessionToken(user: StoredUser) {
    const payload = {
      uid: user.id,
      role: user.role,
      name: user.displayName,
      exp: Date.now() + SESSION_TTL_MS
    };

    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const signature = crypto
      .createHmac("sha256", env.SESSION_SECRET)
      .update(encoded)
      .digest("base64url");

    return `${encoded}.${signature}`;
  }

  private verifySessionToken(token: string | undefined) {
    if (!token || !token.includes(".")) {
      return null;
    }

    const [encoded, signature] = token.split(".");
    if (!encoded || !signature) {
      return null;
    }

    const expected = crypto
      .createHmac("sha256", env.SESSION_SECRET)
      .update(encoded)
      .digest("base64url");

    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      return null;
    }

    try {
      const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
        uid?: string;
        exp?: number;
      };

      if (!payload.exp || payload.exp < Date.now()) {
        return null;
      }

      return payload;
    } catch {
      return null;
    }
  }

  private setSessionCookie(reply: FastifyReply, token: string) {
    reply.setCookie("flowmind_session", token, {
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
