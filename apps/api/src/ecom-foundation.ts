import { EcomLoginThrottle } from './ecom-login-throttle';
import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
  Header,
} from '@nestjs/common';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { EcomMemberRole } from '@prisma/client';
import { Db } from './db';

export type EcomPrincipal = {
  memberId: string;
  businessId: string;
  sessionId: string;
  role: EcomMemberRole;
};

type EcomRequest = {
  headers: { authorization?: string };
  ecom?: EcomPrincipal;
};

class EcomLoginDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(72)
  password!: string;
}

function enabled(): void {
  if (process.env.ECOM_PORTAL_ENABLED !== 'true') {
    throw new NotFoundException();
  }
}

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid or expired ECOM credentials');
}

const permissions: Record<EcomMemberRole, readonly string[]> = {
  FOOTWEAR_PARTNER: [
    'ECOM_BUSINESS_READ',
    'ECOM_PARTNERSHIP_READ',
    'ECOM_ONLINE_SALES_READ',
    'ECOM_ONLINE_COST_READ',
    'ECOM_ONLINE_PRICE_MANAGE',
    'ECOM_ALLOCATION_REQUEST',
    'ECOM_MARKETING_MANAGE',
    'ECOM_ORDERS_MANAGE',
  ],
  OPERATING_PARTNER: [
    'ECOM_BUSINESS_READ',
    'ECOM_PARTNERSHIP_READ',
    'ECOM_ONLINE_SALES_READ',
    'ECOM_ONLINE_COST_READ',
    'ECOM_ONLINE_PRICE_MANAGE',
    'ECOM_ALLOCATION_REQUEST',
    'ECOM_MARKETING_MANAGE',
    'ECOM_ORDERS_MANAGE',
  ],
};

@Injectable()
export class EcomSessionGuard implements CanActivate {
  constructor(private readonly db: Db) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    enabled();

    const request = context.switchToHttp().getRequest<EcomRequest>();
    const header = request.headers.authorization;

    const match = typeof header === 'string'
      ? /^Bearer (ec1_[A-Za-z0-9_-]{43})$/.exec(header)
      : null;

    if (!match) {
      throw unauthorized();
    }

    const session = await this.db.ecomSession.findUnique({
      where: { tokenHash: digest(match[1]) },
      select: {
        id: true,
        authVersion: true,
        expiresAt: true,
        revokedAt: true,
        member: {
          select: {
            id: true,
            businessId: true,
            active: true,
            authVersion: true,
            role: true,
            business: { select: { active: true } },
          },
        },
      },
    });

    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.member.active ||
      !session.member.business.active ||
      session.authVersion !== session.member.authVersion
    ) {
      throw unauthorized();
    }

    request.ecom = {
      memberId: session.member.id,
      businessId: session.member.businessId,
      sessionId: session.id,
      role: session.member.role,
    };

    return true;
  }
}

@Injectable()
export class EcomFoundationService {
  constructor(private readonly db: Db) {}

  async login(dto: EcomLoginDto) {
    enabled();

    if (Buffer.byteLength(dto.password, 'utf8') > 72) {
      throw unauthorized();
    }

    const email = dto.email.trim().toLowerCase();

    const member = await this.db.ecomMember.findUnique({
      where: { email },
      select: {
        id: true,
        businessId: true,
        passwordHash: true,
        authVersion: true,
        active: true,
        lockedUntil: true,
        business: { select: { active: true } },
      },
    });

    if (
      !member ||
      !member.active ||
      !member.business.active ||
      (member.lockedUntil && member.lockedUntil.getTime() > Date.now())
    ) {
      throw unauthorized();
    }

    const valid = await bcrypt.compare(dto.password, member.passwordHash);

    const result = await this.db.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT "id" FROM "EcomMember"
        WHERE "id" = ${member.id}::uuid
        FOR UPDATE
      `;

      const current = await tx.ecomMember.findUniqueOrThrow({
        where: { id: member.id },
        include: { business: true },
      });

      const now = new Date();

      if (
        !current.active ||
        !current.business.active ||
        current.authVersion !== member.authVersion ||
        current.passwordHash !== member.passwordHash ||
        current.email !== email ||
        (current.lockedUntil && current.lockedUntil > now)
      ) {
        return null;
      }

      if (!valid) {
        const failures = current.failedLogins + 1;
        const lock = failures >= 5;

        await tx.ecomMember.update({
          where: { id: current.id },
          data: {
            failedLogins: lock ? 0 : failures,
            lockedUntil: lock
              ? new Date(now.getTime() + 15 * 60 * 1000)
              : null,
          },
        });

        await tx.ecomAuditEvent.create({
          data: {
            businessId: current.businessId,
            actorId: current.id,
            action: lock ? 'ECOM_LOGIN_LOCKED' : 'ECOM_LOGIN_FAILED',
            entityType: 'EcomMember',
            entityId: current.id,
          },
        });

        return null;
      }

      const token = 'ec1_' + randomBytes(32).toString('base64url');
      const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

      await tx.ecomMember.update({
        where: { id: current.id },
        data: {
          failedLogins: 0,
          lockedUntil: null,
        },
      });

      const session = await tx.ecomSession.create({
        data: {
          memberId: current.id,
          tokenHash: digest(token),
          authVersion: current.authVersion,
          expiresAt,
        },
      });

      await tx.ecomAuditEvent.create({
        data: {
          businessId: current.businessId,
          actorId: current.id,
          action: 'ECOM_LOGIN_SUCCEEDED',
          entityType: 'EcomSession',
          entityId: session.id,
        },
      });

      return {
        accessToken: token,
        tokenType: 'Bearer',
        expiresAt,
      };
    });

    if (!result) {
      throw unauthorized();
    }

    return result;
  }

  async logout(principal: EcomPrincipal) {
    return this.db.$transaction(async tx => {
      const result = await tx.ecomSession.updateMany({
        where: {
          id: principal.sessionId,
          memberId: principal.memberId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });

      if (result.count === 1) {
        await tx.ecomAuditEvent.create({
          data: {
            businessId: principal.businessId,
            actorId: principal.memberId,
            action: 'ECOM_LOGOUT',
            entityType: 'EcomSession',
            entityId: principal.sessionId,
          },
        });
      }

      return { signedOut: true };
    });
  }

  async workspace(principal: EcomPrincipal) {
    const grants = permissions[principal.role];

    if (!grants?.includes('ECOM_BUSINESS_READ')) {
      throw new ForbiddenException();
    }

    const now = new Date();

    const business = await this.db.ecomBusiness.findFirst({
      where: {
        id: principal.businessId,
        active: true,
        members: {
          some: {
            id: principal.memberId,
            role: principal.role,
            active: true,
          },
        },
      },
      select: {
        id: true,
        code: true,
        name: true,
        currency: true,
        policies: {
          where: {
            effectiveFrom: { lte: now },
            OR: [
              { effectiveTo: null },
              { effectiveTo: { gt: now } },
            ],
          },
          select: {
            version: true,
            footwearPartnerBps: true,
            operatingPartnerBps: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
          take: 2,
        },
      },
    });

    if (!business || business.policies.length > 1) {
      throw new ForbiddenException('ECOM workspace unavailable');
    }

    const { policies, ...identity } = business;

    return {
      business: identity,
      memberId: principal.memberId,
      role: principal.role,
      permissions: grants,
      profitPolicy: policies[0] ?? null,
      profitPolicyConfigured: policies.length === 1,
      distributionExecutionEnabled: false,
      financialPostingEnabled: false,
      storefrontCheckoutEnabled: false,
    };
  }
}

@Controller('ecom/auth')
export class EcomAuthController {
  constructor(
    private readonly service: EcomFoundationService,
    private readonly throttle: EcomLoginThrottle
  ) {}

  @Post('login')
  @Header('Cache-Control', 'no-store')
  login(@Body() dto: EcomLoginDto) {
    enabled(); return this.throttle.run(dto.email, () => this.service.login(dto));
  }

  @Post('logout')
  @UseGuards(EcomSessionGuard)
  @Header('Cache-Control', 'no-store')
  logout(@Req() request: EcomRequest) {
    return this.service.logout(request.ecom!);
  }

  @Get('session')
  @UseGuards(EcomSessionGuard)
  @Header('Cache-Control', 'no-store')
  session(@Req() request: EcomRequest) {
    const principal = request.ecom!;

    return {
      authenticated: true,
      memberId: principal.memberId,
      businessId: principal.businessId,
      role: principal.role,
      permissions: permissions[principal.role],
    };
  }
}

@Controller('ecom/business')
@UseGuards(EcomSessionGuard)
export class EcomBusinessController {
  constructor(private readonly service: EcomFoundationService) {}

  @Get('workspace')
  @Header('Cache-Control', 'no-store')
  workspace(@Req() request: EcomRequest) {
    return this.service.workspace(request.ecom!);
  }
}
