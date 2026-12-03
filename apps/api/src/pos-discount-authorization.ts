import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import * as bcrypt from 'bcryptjs';

import {
  ManualDiscountRequest,
  ManualDiscountCalculation,
} from './pos-discount-policy';

import { Principal } from './auth';

export const DISCOUNT_APPROVAL_VALIDITY_MS =
  5 * 60 * 1000;

export interface DiscountCheckoutIdentity {
  locationId: string;
  deviceId: string;
  shiftId: string;
  localSaleId: string;
  cashierId: string;
  customerId?: string;
}

export interface DiscountApprovalCredentials {
  email: string;
  password: string;
}

type Tx = Prisma.TransactionClient;

const decimal = (cents: number) =>
  new Prisma.Decimal(cents).div(100);

export function discountCartHash(
  identity: DiscountCheckoutIdentity,
  request: ManualDiscountRequest,
  calculation: ManualDiscountCalculation,
): string {
  const canonical = {
    version: 'R11-D2B-V1',

    locationId: identity.locationId,
    deviceId: identity.deviceId,
    shiftId: identity.shiftId,
    localSaleId: identity.localSaleId,
    cashierId: identity.cashierId,
    customerId: identity.customerId ?? null,

    kind: request.kind,
    value: request.value,
    reason: request.reason.trim(),

    grossCents: calculation.grossCents,
    clearanceCents: calculation.clearanceCents,
    manualCents: calculation.manualCents,
    netCents: calculation.netCents,

    lines: [...calculation.lines]
      .sort((a,b) =>
        a.variantId.localeCompare(b.variantId)
      )
      .map(line => ({
        variantId: line.variantId,
        quantity: line.quantity,
        grossCents: line.grossCents,
        clearanceCents: line.clearanceCents,
        manualCents: line.manualCents,
        netCents: line.netCents,
      })),
  };

  return createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex');
}

async function assertCheckoutIdentity(
  tx: Tx,
  identity: DiscountCheckoutIdentity,
  actor: Principal,
): Promise<void> {

  if (actor.id !== identity.cashierId) {
    throw new ForbiddenException(
      'Discount request must belong to the active cashier'
    );
  }

  if (
    !actor.roles.includes('CASHIER') &&
    !actor.roles.includes('BRANCH_MANAGER') &&
    !actor.roles.includes('SUPER_ADMIN')
  ) {
    throw new ForbiddenException(
      'POS checkout authority required'
    );
  }

  if (
    !actor.roles.includes('SUPER_ADMIN') &&
    !actor.locations.includes(identity.locationId)
  ) {
    throw new ForbiddenException(
      'Branch access denied'
    );
  }

  const shift = await tx.posShift.findUnique({
    where: { id: identity.shiftId },
  });

  if (
    !shift ||
    shift.status !== 'OPEN' ||
    shift.cashierId !== identity.cashierId ||
    shift.deviceId !== identity.deviceId ||
    shift.locationId !== identity.locationId
  ) {
    throw new ConflictException(
      'Active cashier shift binding required'
    );
  }

  const device = await tx.posDevice.findUnique({
    where: { id: identity.deviceId },
  });

  if (
    !device ||
    !device.active ||
    device.locationId !== identity.locationId
  ) {
    throw new ConflictException(
      'Active branch POS device required'
    );
  }
}

export async function createManualDiscountApproval(
  tx: Tx,
  identity: DiscountCheckoutIdentity,
  request: ManualDiscountRequest,
  calculation: ManualDiscountCalculation,
  credentials: DiscountApprovalCredentials,
  actor: Principal,
) {

  await assertCheckoutIdentity(
    tx,
    identity,
    actor,
  );

  if (
    !calculation.managerRequired ||
    calculation.manualCents <= 0
  ) {
    throw new BadRequestException(
      'Independent approval is not required'
    );
  }

  if (
    typeof credentials.email !== 'string' ||
    typeof credentials.password !== 'string' ||
    credentials.email.length > 254 ||
    credentials.password.length > 256 ||
    !credentials.email.trim() ||
    !credentials.password
  ) {
    throw new ForbiddenException(
      'Invalid manager credentials'
    );
  }

  const manager = await tx.user.findUnique({
    where: {
      email: credentials.email
        .trim()
        .toLowerCase(),
    },
    include: {
      roles: {
        include: { role: true },
      },
      locations: true,
    },
  });

  if (
    !manager ||
    manager.status !== 'ACTIVE' ||
    manager.id === identity.cashierId
  ) {
    throw new ForbiddenException(
      'Independent manager authorization required'
    );
  }

  const roles = manager.roles.map(
    entry => entry.role.code
  );

  const isHQ = roles.includes('SUPER_ADMIN');

  const isBranchManager =
    roles.includes('BRANCH_MANAGER') &&
    manager.locations.some(
      entry =>
        entry.locationId === identity.locationId
    );

  if (
    (!isHQ && !isBranchManager) ||
    !(await bcrypt.compare(
      credentials.password,
      manager.passwordHash,
    ))
  ) {
    throw new ForbiddenException(
      'Invalid manager authorization'
    );
  }

  const cartHash = discountCartHash(
    identity,
    request,
    calculation,
  );

  const now = new Date();

  const approval =
    await tx.posManualDiscountApproval.create({
      data: {
        locationId: identity.locationId,
        deviceId: identity.deviceId,
        shiftId: identity.shiftId,
        localSaleId: identity.localSaleId,
        cashierId: identity.cashierId,
        approvedById: manager.id,
        cartHash,
        discountKind: request.kind,
        discountValue:
          new Prisma.Decimal(request.value),
        baseAmount:
          decimal(calculation.afterClearanceCents),
        approvedAmount:
          decimal(calculation.manualCents),
        reason: request.reason.trim(),
        createdAt: now,
        expiresAt: new Date(
          now.getTime() +
          DISCOUNT_APPROVAL_VALIDITY_MS
        ),
      },
    });

  await tx.auditLog.create({
    data: {
      actorId: manager.id,
      action: 'POS_MANUAL_DISCOUNT_APPROVED',
      entityType: 'PosManualDiscountApproval',
      entityId: approval.id,
      after: {
        locationId: identity.locationId,
        deviceId: identity.deviceId,
        shiftId: identity.shiftId,
        localSaleId: identity.localSaleId,
        cashierId: identity.cashierId,
        cartHash,
        kind: request.kind,
        value: request.value,
        approvedAmount:
          approval.approvedAmount.toFixed(2),
        reason: approval.reason,
        expiresAt:
          approval.expiresAt.toISOString(),
      },
    },
  });

  return {
    approvalId: approval.id,
    approvedAmount:
      approval.approvedAmount.toFixed(2),
    expiresAt:
      approval.expiresAt.toISOString(),
  };
}

export async function verifyManualDiscountApproval(
  tx: Tx,
  identity: DiscountCheckoutIdentity,
  request: ManualDiscountRequest,
  calculation: ManualDiscountCalculation,
  approvalId: string | undefined,
  actor: Principal,
): Promise<string | null> {

  await assertCheckoutIdentity(
    tx,
    identity,
    actor,
  );

  if (!calculation.managerRequired) {
    return null;
  }

  if (!approvalId) {
    throw new ForbiddenException(
      'Manager approval required'
    );
  }

  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtext(${`pos-discount-approval:${approvalId}`})
    )
  `;

  const approval =
    await tx.posManualDiscountApproval.findUnique({
      where: { id: approvalId },
    });

  const expectedHash = discountCartHash(
    identity,
    request,
    calculation,
  );

  if (
    !approval ||
    approval.consumedAt !== null ||
    approval.consumedSaleId !== null ||
    approval.expiresAt <= new Date() ||
    approval.approvedById === identity.cashierId ||
    approval.cashierId !== identity.cashierId ||
    approval.locationId !== identity.locationId ||
    approval.deviceId !== identity.deviceId ||
    approval.shiftId !== identity.shiftId ||
    approval.localSaleId !== identity.localSaleId ||
    approval.cartHash !== expectedHash ||
    approval.discountKind !== request.kind ||
    !approval.discountValue.equals(request.value) ||
    !approval.baseAmount.equals(
      decimal(calculation.afterClearanceCents)
    ) ||
    !approval.approvedAmount.equals(
      decimal(calculation.manualCents)
    )
  ) {
    throw new ForbiddenException(
      'Discount approval is invalid, expired or no longer matches the cart'
    );
  }

  const manager = await tx.user.findUnique({
    where: { id: approval.approvedById },
    include: {
      roles: { include: { role: true } },
      locations: true,
    },
  });

  const roles =
    manager?.roles.map(entry => entry.role.code) ?? [];

  if (
    !manager ||
    manager.status !== 'ACTIVE' ||
    (
      !roles.includes('SUPER_ADMIN') &&
      !(
        roles.includes('BRANCH_MANAGER') &&
        manager.locations.some(
          entry =>
            entry.locationId === identity.locationId
        )
      )
    )
  ) {
    throw new ForbiddenException(
      'Manager approval authority is no longer valid'
    );
  }

  return approval.id;
}

export async function consumeManualDiscountApproval(
  tx: Tx,
  approvalId: string,
  saleId: string,
): Promise<void> {

  const now = new Date();

  const consumed =
    await tx.posManualDiscountApproval.updateMany({
      where: {
        id: approvalId,
        consumedAt: null,
        consumedSaleId: null,
        expiresAt: { gt: now },
      },
      data: {
        consumedAt: now,
        consumedSaleId: saleId,
      },
    });

  if (consumed.count !== 1) {
    throw new ConflictException(
      'Discount approval could not be consumed'
    );
  }
}