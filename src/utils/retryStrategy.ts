export interface RetryOptions {
  maxAttempts: number;
  initialDelay: number;
  maxDelay: number;
  factor: number;
}

export class ExponentialBackoff {
  private attempts = 0;

  constructor(
    private initialDelay: number = 1000,
    private maxDelay: number = 30000,
    private factor: number = 2,
    private maxAttempts: number = 5
  ) {}

  async execute<T>(
    operation: () => Promise<T>,
    onRetry?: (error: Error, attempt: number) => void
  ): Promise<T> {
    this.attempts = 0;

    while (this.attempts < this.maxAttempts) {
      try {
        return await operation();
      } catch (error) {
        this.attempts++;

        if (this.attempts >= this.maxAttempts) {
          throw error;
        }

        const delay = this.calculateDelay();

        if (onRetry) {
          onRetry(error as Error, this.attempts);
        }

        await this.sleep(delay);
      }
    }

    throw new Error('Max retry attempts reached');
  }

  private calculateDelay(): number {
    const exponentialDelay = this.initialDelay * Math.pow(this.factor, this.attempts - 1);
    const jitteredDelay = exponentialDelay * (0.5 + Math.random() * 0.5);
    return Math.min(jitteredDelay, this.maxDelay);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  reset(): void {
    this.attempts = 0;
  }
}

export class CircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';

  constructor(
    private threshold: number = 5,
    private timeout: number = 60000
  ) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.lastFailureTime > this.timeout) {
        this.state = 'half-open';
      } else {
        throw new Error('Circuit breaker is open');
      }
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    if (this.state === 'half-open') {
      this.state = 'closed';
      this.failures = 0;
    }
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();

    if (this.failures >= this.threshold) {
      this.state = 'open';
    }
  }

  getState(): string {
    return this.state;
  }

  reset(): void {
    this.failures = 0;
    this.lastFailureTime = 0;
    this.state = 'closed';
  }
}
