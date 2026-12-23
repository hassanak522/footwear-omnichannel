import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Header,
  HttpException,
  Injectable,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import {
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

import { EcomLoginThrottle } from './ecom-login-throttle';
import * as bcrypt from 'bcryptjs';

import { Db } from './db';

import {
  CurrentUser,
  JwtAuthGuard,
  Principal,
  Roles,
  RolesGuard,
} from './auth';

import {
  EcomPrincipal,
  EcomSessionGuard,
} from './ecom-foundation';

class ChangeEcomPasswordDto {
  @IsString()
  @MinLength(12)
  @MaxLength(72)
  currentPassword!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(72)
  newPassword!: string;
}

class EcomAccountControlDto {
  @IsUUID()
  businessId!: string;

  @IsUUID()
  memberId!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  reason!: string;
}

type AuthorizedRequest = {
  ecom: EcomPrincipal;
};

@Injectable()
export class EcomSecurityService {
  constructor(
    private readonly db: Db,
    private readonly throttle: EcomLoginThrottle
  ) {}

  async logoutAll(actor: EcomPrincipal) {
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT "id"
        FROM "EcomMember"
        WHERE "id" = ${actor.memberId}::uuid
          AND "businessId" = ${actor.businessId}::uuid
        FOR UPDATE
      `;

      const member = await tx.ecomMember.findFirst({
        where: {
          id: actor.memberId,
          businessId: actor.businessId,
          active: true,
          business: { active: true },
        },
        select: {
          id: true,
          authVersion: true,
        },
      });

      if (!member) {
        throw new UnauthorizedException();
      }

      const session = await tx.ecomSession.findFirst({
        where: {
          id: actor.sessionId,
          memberId: actor.memberId,
          authVersion: member.authVersion,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
      });

      if (!session) {
        throw new UnauthorizedException();
      }

      await tx.ecomMember.update({
        where: { id: member.id },
        data: {
          authVersion: { increment: 1 },
        },
      });

      const revoked = await tx.ecomSession.updateMany({
        where: {
          memberId: member.id,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });

      await tx.ecomAuditEvent.create({
        data: {
          businessId: actor.businessId,
          actorId: actor.memberId,
          action: 'ECOM_ALL_SESSIONS_REVOKED',
          entityType: 'EcomMember',
          entityId: actor.memberId,
          details: { revokedSessions: revoked.count },
        },
      });

      return {
        signedOut: true,
        revokedSessions: revoked.count,
      };
    }, {
      isolationLevel: 'Serializable',
      timeout: 30000,
    });
  }

  async changePassword(
    actor: EcomPrincipal,
    dto: ChangeEcomPasswordDto
  ) {
    return this.throttle.run(
      'password-change:' + actor.memberId,
      async () => {
        if (
          Buffer.byteLength(dto.currentPassword, 'utf8') > 72 ||
          Buffer.byteLength(dto.newPassword, 'utf8') > 72 ||
          dto.currentPassword === dto.newPassword
        ) {
          throw new BadRequestException(
            'A different valid password is required'
          );
        }

        const member = await this.db.ecomMember.findFirst({
          where: {
            id: actor.memberId,
            businessId: actor.businessId,
            active: true,
            business: { active: true },
          },
          select: {
            id: true,
            passwordHash: true,
            authVersion: true,
          },
        });

        if (!member) {
          throw new UnauthorizedException();
        }

        const valid = await bcrypt.compare(
          dto.currentPassword,
          member.passwordHash
        );

        if (!valid) {
          await this.db.ecomAuditEvent.create({
            data: {
              businessId: actor.businessId,
              actorId: actor.memberId,
              action: 'ECOM_PASSWORD_CHANGE_REJECTED',
              entityType: 'EcomMember',
              entityId: actor.memberId,
            },
          });

          throw new UnauthorizedException(
            'Current password verification failed'
          );
        }

        const passwordHash = await bcrypt.hash(
          dto.newPassword,
          12
        );

        return this.db.$transaction(async tx => {
          await tx.$queryRaw`
            SELECT "id"
            FROM "EcomMember"
            WHERE "id" = ${actor.memberId}::uuid
              AND "businessId" = ${actor.businessId}::uuid
            FOR UPDATE
          `;

          const session = await tx.ecomSession.findFirst({
            where: {
              id: actor.sessionId,
              memberId: member.id,
              authVersion: member.authVersion,
              revokedAt: null,
              expiresAt: { gt: new Date() },
            },
          });

          if (!session) {
            throw new UnauthorizedException();
          }

          const changed = await tx.ecomMember.updateMany({
            where: {
              id: member.id,
              businessId: actor.businessId,
              authVersion: member.authVersion,
              passwordHash: member.passwordHash,
              active: true,
              business: { active: true },
            },
            data: {
              passwordHash,
              authVersion: { increment: 1 },
              failedLogins: 0,
              lockedUntil: null,
            },
          });

          if (changed.count !== 1) {
            throw new ConflictException(
              'Account changed. Please sign in again.'
            );
          }

          const revoked = await tx.ecomSession.updateMany({
            where: {
              memberId: member.id,
              revokedAt: null,
            },
            data: { revokedAt: new Date() },
          });

          await tx.ecomAuditEvent.create({
            data: {
              businessId: actor.businessId,
              actorId: member.id,
              action: 'ECOM_PASSWORD_CHANGED',
              entityType: 'EcomMember',
              entityId: member.id,
              details: { revokedSessions: revoked.count },
            },
          });

          return {
            passwordChanged: true,
            signInRequired: true,
          };
        }, {
          isolationLevel: 'Serializable',
          timeout: 30000,
        });
      }
    );
  }

  async administer(
    dto: EcomAccountControlDto,
    administrator: Principal,
    suspend: boolean
  ) {
    const reason = dto.reason.trim();

    if (reason.length < 8) {
      throw new BadRequestException(
        'A meaningful reason is required'
      );
    }

    return this.db.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT "id"
        FROM "EcomMember"
        WHERE "id" = ${dto.memberId}::uuid
          AND "businessId" = ${dto.businessId}::uuid
        FOR UPDATE
      `;

      const member = await tx.ecomMember.findFirst({
        where: {
          id: dto.memberId,
          businessId: dto.businessId,
        },
        select: {
          id: true,
          active: true,
        },
      });

      if (!member) {
        throw new NotFoundException('ECOM member not found');
      }

      const revoked = await tx.ecomSession.updateMany({
        where: {
          memberId: member.id,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });

      await tx.ecomMember.update({
        where: { id: member.id },
        data: {
          authVersion: { increment: 1 },
          ...(suspend ? { active: false } : {}),
        },
      });

      const event = suspend
        ? 'ECOM_MEMBER_SUSPENDED'
        : 'ECOM_ADMIN_SESSION_REVOCATION';

      await tx.ecomAuditEvent.create({
        data: {
          businessId: dto.businessId,
          action: event,
          entityType: 'EcomMember',
          entityId: member.id,
          details: {
            erpAdministratorId: administrator.id,
            reason,
            revokedSessions: revoked.count,
          },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: administrator.id,
          action: event,
          entityType: 'EcomMember',
          entityId: member.id,
          after: {
            businessId: dto.businessId,
            suspended: suspend || !member.active,
            revokedSessions: revoked.count,
            reason,
          },
        },
      });

      return {
        memberId: member.id,
        suspended: suspend || !member.active,
        revokedSessions: revoked.count,
      };
    }, {
      isolationLevel: 'Serializable',
      timeout: 30000,
    });
  }
}

@Controller('ecom/security')
@UseGuards(EcomSessionGuard)
export class EcomSecurityController {
  constructor(
    private readonly service: EcomSecurityService
  ) {}

  @Post('logout-all')
  @Header('Cache-Control', 'no-store')
  logoutAll(@Req() request: AuthorizedRequest) {
    return this.service.logoutAll(request.ecom);
  }

  @Post('change-password')
  @Header('Cache-Control', 'no-store')
  changePassword(
    @Req() request: AuthorizedRequest,
    @Body() dto: ChangeEcomPasswordDto
  ) {
    return this.service.changePassword(request.ecom, dto);
  }
}

@Controller('ecom-administration')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class EcomAdministrationController {
  constructor(
    private readonly service: EcomSecurityService
  ) {}

  @Post('suspend-member')
  @Header('Cache-Control', 'no-store')
  suspend(
    @Body() dto: EcomAccountControlDto,
    @CurrentUser() administrator: Principal
  ) {
    return this.service.administer(
      dto,
      administrator,
      true
    );
  }

  @Post('revoke-member-sessions')
  @Header('Cache-Control', 'no-store')
  revokeSessions(
    @Body() dto: EcomAccountControlDto,
    @CurrentUser() administrator: Principal
  ) {
    return this.service.administer(
      dto,
      administrator,
      false
    );
  }
}
