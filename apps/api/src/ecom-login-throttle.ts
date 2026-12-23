import { HttpException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

type WindowEntry = {
  start: number;
  count: number;
};

@Injectable()
export class EcomLoginThrottle {
  private readonly entries = new Map<string, WindowEntry>();
  private active = 0;

  private take(key: string, maximum: number): void {
    const now = Date.now();
    const duration = 60000;

    if (this.entries.size >= 4096) {
      for (const [id, entry] of this.entries) {
        if (now - entry.start >= duration) {
          this.entries.delete(id);
        }
      }
    }

    let current = this.entries.get(key);

    if (!current || now - current.start >= duration) {
      if (!current && this.entries.size >= 4096) {
        throw new HttpException(
          'Authentication temporarily unavailable',
          429
        );
      }

      current = { start: now, count: 0 };
      this.entries.set(key, current);
    }

    if (current.count >= maximum) {
      throw new HttpException(
        'Too many login attempts. Please try again shortly.',
        429
      );
    }

    current.count++;
  }

  async run<T>(
    email: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const identity = createHash('sha256')
      .update(email.trim().toLowerCase())
      .digest('hex');

    this.take('global', 120);
    this.take('account:' + identity, 10);

    if (this.active >= 8) {
      throw new HttpException(
        'Authentication capacity reached. Please retry shortly.',
        429
      );
    }

    this.active++;

    try {
      return await operation();
    } finally {
      this.active--;
    }
  }
}
