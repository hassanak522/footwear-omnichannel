import {runtimeSetting} from './runtime-configuration';
import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';

export const CASHIER_MANUAL_DISCOUNT_BPS = 2000;

export type ManualDiscountKind = 'PERCENT' | 'FIXED';

export interface ManualDiscountRequest {
  kind: ManualDiscountKind;
  value: number;
  reason: string;
}

export interface DiscountableLine {
  variantId: string;
  quantity: number;
  grossCents: number;
  clearanceCents: number;
}

export interface DiscountedLine extends DiscountableLine {
  afterClearanceCents: number;
  manualCents: number;
  netCents: number;
}

export interface ManualDiscountCalculation {
  grossCents: number;
  clearanceCents: number;
  afterClearanceCents: number;
  manualCents: number;
  totalDiscountCents: number;
  netCents: number;
  managerRequired: boolean;
  reason: string | null;
  lines: DiscountedLine[];
}

const MAX_MONEY_CENTS = 999999999999;

function assertMoney(value: number): void {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_MONEY_CENTS
  ) {
    throw new BadRequestException(
      'Invalid monetary amount'
    );
  }
}

function decimalHundredths(value: number): number {
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    Math.abs(value * 100 - Math.round(value * 100)) > 0.000001
  ) {
    throw new BadRequestException(
      'Discount must have at most two decimal places'
    );
  }

  const result = Math.round(value * 100);
  assertMoney(result);
  return result;
}

function proportionalAllocation(
  lines: { variantId: string; baseCents: number }[],
  amount: number,
): Map<string, number> {
  const total = lines.reduce(
    (sum, line) => sum + line.baseCents,
    0,
  );

  assertMoney(total);
  assertMoney(amount);

  if (amount > total) {
    throw new BadRequestException(
      'Discount exceeds payable amount'
    );
  }

  if (amount === 0) {
    return new Map(
      lines.map(line => [line.variantId, 0])
    );
  }

  if (total <= 0) {
    throw new BadRequestException(
      'No payable amount available for discount'
    );
  }

  const denominator = BigInt(total);

  const allocations = lines.map(line => {
    const numerator =
      BigInt(line.baseCents) * BigInt(amount);

    return {
      variantId: line.variantId,
      cents: Number(numerator / denominator),
      remainder: numerator % denominator,
    };
  });

  let remaining = amount - allocations.reduce(
    (sum, line) => sum + line.cents,
    0,
  );

  allocations.sort((a, b) => {
    if (a.remainder > b.remainder) return -1;
    if (a.remainder < b.remainder) return 1;

    return a.variantId.localeCompare(b.variantId);
  });

  for (const line of allocations) {
    if (remaining === 0) break;

    line.cents++;
    remaining--;
  }

  if (remaining !== 0) {
    throw new BadRequestException(
      'Discount allocation is incomplete'
    );
  }

  return new Map(
    allocations.map(line => [
      line.variantId,
      line.cents,
    ])
  );
}

export function calculateManualDiscount(
  input: DiscountableLine[],
  request?: ManualDiscountRequest,
): ManualDiscountCalculation {
  if (
    input.length === 0 ||
    input.length > 1000 ||
    new Set(
      input.map(line => line.variantId)
    ).size !== input.length
  ) {
    throw new BadRequestException(
      'Invalid discount cart'
    );
  }

  const lines = input.map(line => {
    assertMoney(line.grossCents);
    assertMoney(line.clearanceCents);

    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0 ||
      line.clearanceCents > line.grossCents
    ) {
      throw new BadRequestException(
        'Invalid discount line'
      );
    }

    return {
      ...line,
      afterClearanceCents:
        line.grossCents - line.clearanceCents,
    };
  });

  const grossCents = lines.reduce(
    (sum, line) => sum + line.grossCents,
    0,
  );

  const clearanceCents = lines.reduce(
    (sum, line) => sum + line.clearanceCents,
    0,
  );

  const afterClearanceCents =
    grossCents - clearanceCents;

  assertMoney(grossCents);
  assertMoney(clearanceCents);
  assertMoney(afterClearanceCents);

  let manualCents = 0;
  let reason: string | null = null;
  let managerRequired = false;

  if (request) {
    if (
      typeof request.reason !== 'string' ||
      request.reason.trim().length < 3 ||
      request.reason.trim().length > 500
    ) {
      throw new BadRequestException(
        'A discount reason of 3-500 characters is required'
      );
    }

    reason = request.reason.trim();

    const value = decimalHundredths(request.value);

    if (
      value <= 0 ||
      afterClearanceCents <= 0
    ) {
      throw new BadRequestException(
        'Manual discount must be positive'
      );
    }

    if (request.kind === 'PERCENT') {
      if (value > 10000) {
        throw new BadRequestException(
          'Percentage discount cannot exceed 100%'
        );
      }

      manualCents = Number(
        (
          BigInt(afterClearanceCents) *
          BigInt(value) +
          BigInt(5000)
        ) / BigInt(10000)
      );

      managerRequired =
        value > CASHIER_MANUAL_DISCOUNT_BPS;

    } else if (request.kind === 'FIXED') {
      manualCents = value;

    } else {
      throw new BadRequestException(
        'Unsupported manual discount type'
      );
    }

    if (
      manualCents <= 0 ||
      manualCents > afterClearanceCents
    ) {
      throw new BadRequestException(
        'Manual discount exceeds payable amount or rounds to zero'
      );
    }

    const exceedsCashierAmount =
      BigInt(manualCents) * BigInt(10000) >
      BigInt(afterClearanceCents) *
      BigInt(CASHIER_MANUAL_DISCOUNT_BPS);

    // A percentage exactly at the authorized limit
    // may round to the nearest paisa.
    if (request.kind === 'FIXED') {
      managerRequired = exceedsCashierAmount;
    }
  }

  const allocations = proportionalAllocation(
    lines.map(line => ({
      variantId: line.variantId,
      baseCents: line.afterClearanceCents,
    })),
    manualCents,
  );

  const result = lines.map(line => {
    const allocated =
      allocations.get(line.variantId) ?? 0;

    const netCents =
      line.afterClearanceCents - allocated;

    assertMoney(netCents);

    return {
      ...line,
      manualCents: allocated,
      netCents,
    };
  });

  const netCents = result.reduce(
    (sum, line) => sum + line.netCents,
    0,
  );

  if (
    netCents !==
    grossCents - clearanceCents - manualCents
  ) {
    throw new BadRequestException(
      'Discount allocation does not reconcile'
    );
  }

  return {
    grossCents,
    clearanceCents,
    afterClearanceCents,
    manualCents,
    totalDiscountCents:
      clearanceCents + manualCents,
    netCents,
    managerRequired,
    reason,
    lines: result,
  };
}

export function requireManualDiscountAuthority(
  calculation: ManualDiscountCalculation,
  verifiedIndependentApproval: boolean,
): void {
  if (
    calculation.managerRequired &&
    !verifiedIndependentApproval
  ) {
    throw new ForbiddenException(
      'Manual discount exceeds cashier authority. Independent manager approval required.'
    );
  }
}


// R11_D2B_CHECKOUT_ACTIVATION_GUARD
// Production activation remains controlled by server feature flags.

export function assertManualDiscountCheckoutReady(): void {
  if (
    runtimeSetting('POS_CLEARANCE_CHECKOUT_ENABLED') !== 'true' ||
    runtimeSetting('POS_MANUAL_DISCOUNT_CHECKOUT_ENABLED') !== 'true'
  ) {
    throw new ForbiddenException(
      'Manual discount checkout is not enabled for this deployment'
    );
  }
}
