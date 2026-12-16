import { createParamDecorator, Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import type { Config } from "@estateswarm/config";
import { PROV_TENANT, withTenant, type Pool } from "@estateswarm/db";
import { CONFIG, DB } from "../tokens.js";
import { verifyToken } from "./token.js";

export type Role = "CUSTOMER" | "BROKER" | "MANAGER" | "ADMIN";

// Who is calling. Built only from a verified token + the database, never from request bodies.
export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
}

interface AuthedRequest {
  headers: Record<string, string | string[] | undefined>;
  auth?: AuthContext;
  socket: { remoteAddress?:string };
}

export function localWorkspace(config:Config, req:AuthedRequest) {
  return config.PROV_LOCAL === "true" && config.NODE_ENV === "development" &&
    ["::1","127.0.0.1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    req.headers.origin === config.WEB_ORIGIN && ["localhost","127.0.0.1"].includes(new URL(config.WEB_ORIGIN).hostname) &&
    ["localhost:" + config.API_PORT,"127.0.0.1:" + config.API_PORT].includes(String(req.headers.host));
}

// Put @UseGuards(AuthGuard) on a controller to require "Authorization: Bearer <token>".
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers.authorization;
    const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : "";

    const claims = verifyToken(token, this.config.AUTH_SECRET);
    if (!claims || (claims.tenantId === PROV_TENANT && !localWorkspace(this.config,request))) throw new UnauthorizedException();

    // The token is valid, but is the user STILL a member of that tenant? Check on every request,
    // so removing a membership takes effect immediately.
    const role = await withTenant(this.db, claims.tenantId, async (client) => {
      const { rows } = await client.query<{ role: Role }>(
        "SELECT role FROM memberships WHERE tenant_id = $1 AND user_id = $2",
        [claims.tenantId, claims.userId],
      );
      return rows[0]?.role;
    });
    if (!role) throw new UnauthorizedException();

    request.auth = { userId: claims.userId, tenantId: claims.tenantId, role };
    return true;
  }
}

// Use as a handler parameter: `list(@CurrentAuth() auth: AuthContext)`. Only valid behind AuthGuard.
export const CurrentAuth = createParamDecorator((_data: unknown, context: ExecutionContext): AuthContext => {
  const auth = context.switchToHttp().getRequest<AuthedRequest>().auth;
  if (!auth) throw new UnauthorizedException(); // AuthGuard missing: fail closed
  return auth;
});
