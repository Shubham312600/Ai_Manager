export interface UploadQuotaOptions {
  maxActiveUploadsPerOwner: number;
  maxActiveUploadsTotal: number;
  maxBytesPerOwner: number;
  maxBytesTotal: number;
}

interface UploadReservation {
  owner: string;
  uploadId: string;
  bytes: number;
}

/**
 * Reserves temporary upload capacity before accepting bytes. The app currently
 * uses one shared workspace, so the total caps apply across all authenticated
 * owners as well as the individual owner cap.
 */
export class UploadQuota {
  private readonly reservations = new Map<string, Map<string, UploadReservation>>();
  private readonly options: UploadQuotaOptions;

  constructor(options: UploadQuotaOptions) {
    const values = Object.values(options);
    if (values.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
      throw new Error('Upload quota limits must be positive safe integers.');
    }
    this.options = options;
  }

  reserve(owner: string, uploadId: string, bytes: number): boolean {
    const ownerKey = this.normalizeOwner(owner);
    if (!ownerKey || !uploadId || !this.isValidByteCount(bytes)) return false;

    const ownerReservations = this.reservations.get(ownerKey);
    if (ownerReservations?.has(uploadId)) return false;

    const ownerUsage = this.getOwnerUsage(ownerKey);
    const totalUsage = this.getTotalUsage();
    if (
      (ownerReservations?.size ?? 0) >= this.options.maxActiveUploadsPerOwner ||
      this.getTotalActiveUploads() >= this.options.maxActiveUploadsTotal ||
      bytes > this.options.maxBytesPerOwner - ownerUsage ||
      bytes > this.options.maxBytesTotal - totalUsage
    ) {
      return false;
    }

    const nextReservations = ownerReservations ?? new Map<string, UploadReservation>();
    nextReservations.set(uploadId, { owner: ownerKey, uploadId, bytes });
    if (!ownerReservations) this.reservations.set(ownerKey, nextReservations);
    return true;
  }

  resize(owner: string, uploadId: string, bytes: number): boolean {
    const ownerKey = this.normalizeOwner(owner);
    if (!ownerKey || !uploadId || !this.isValidByteCount(bytes)) return false;

    const reservation = this.reservations.get(ownerKey)?.get(uploadId);
    if (!reservation) return false;

    const ownerUsage = this.getOwnerUsage(ownerKey) - reservation.bytes;
    const totalUsage = this.getTotalUsage() - reservation.bytes;
    if (
      bytes > this.options.maxBytesPerOwner - ownerUsage ||
      bytes > this.options.maxBytesTotal - totalUsage
    ) {
      return false;
    }

    reservation.bytes = bytes;
    return true;
  }

  release(owner: string, uploadId: string): boolean {
    const ownerKey = this.normalizeOwner(owner);
    if (!ownerKey || !uploadId) return false;

    const ownerReservations = this.reservations.get(ownerKey);
    if (!ownerReservations?.delete(uploadId)) return false;
    if (ownerReservations.size === 0) this.reservations.delete(ownerKey);
    return true;
  }

  getUsage(owner: string): { activeUploads: number; reservedBytes: number } {
    const ownerKey = this.normalizeOwner(owner);
    const ownerReservations = ownerKey ? this.reservations.get(ownerKey) : undefined;
    return {
      activeUploads: ownerReservations?.size ?? 0,
      reservedBytes: ownerReservations
        ? [...ownerReservations.values()].reduce((sum, reservation) => sum + reservation.bytes, 0)
        : 0,
    };
  }

  private getOwnerUsage(owner: string): number {
    return this.getUsage(owner).reservedBytes;
  }

  private getTotalUsage(): number {
    let total = 0;
    for (const reservations of this.reservations.values()) {
      for (const reservation of reservations.values()) total += reservation.bytes;
    }
    return total;
  }

  private getTotalActiveUploads(): number {
    let total = 0;
    for (const reservations of this.reservations.values()) total += reservations.size;
    return total;
  }

  private normalizeOwner(owner: string): string {
    return typeof owner === 'string' ? owner.trim().toLowerCase() : '';
  }

  private isValidByteCount(bytes: number): boolean {
    return Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= this.options.maxBytesPerOwner;
  }
}

interface RateWindow {
  startedAt: number;
  windowMs: number;
  requests: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/** Small fixed-window limiter used for authenticated upload control routes. */
export class UploadRateLimiter {
  private readonly windows = new Map<string, RateWindow>();

  constructor(private readonly maxTrackedKeys = 4096) {
    if (!Number.isSafeInteger(maxTrackedKeys) || maxTrackedKeys <= 0) {
      throw new Error('Rate limiter capacity must be a positive safe integer.');
    }
  }

  consume(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): RateLimitResult {
    if (!key || !Number.isSafeInteger(limit) || limit <= 0 || !Number.isSafeInteger(windowMs) || windowMs <= 0) {
      return { allowed: false, retryAfterMs: windowMs > 0 ? windowMs : 60_000 };
    }

    let window = this.windows.get(key);
    if (!window) {
      if (this.windows.size >= this.maxTrackedKeys) {
        this.prune(now);
        if (this.windows.size >= this.maxTrackedKeys) {
          return { allowed: false, retryAfterMs: windowMs };
        }
      }
      window = { startedAt: now, windowMs, requests: 0 };
      this.windows.set(key, window);
    } else if (now < window.startedAt || now - window.startedAt >= windowMs) {
      window = { startedAt: now, windowMs, requests: 0 };
      this.windows.set(key, window);
    }

    if (window.requests >= limit) {
      return {
        allowed: false,
        retryAfterMs: Math.max(1, windowMs - (now - window.startedAt)),
      };
    }

    window.requests += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) {
      if (now < window.startedAt || now - window.startedAt >= window.windowMs) {
        this.windows.delete(key);
      }
    }
  }
}
