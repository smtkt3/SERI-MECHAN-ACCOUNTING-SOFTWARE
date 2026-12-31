import { DomainRuleViolationError } from '../../common/errors/domain.exception';

interface Ticket {
  enter: () => void;
  expires: number;
  reject: () => void;
}
interface Lane {
  busy: number;
  waiting: Set<Ticket>;
}

// Local backpressure only. No work survives a request and no permit implies
// that a journal exists. PostgreSQL remains authoritative across all replicas.
export class FairAdmission {
  private readonly lanes = new Map<string, Lane>();
  private readonly ready = new Set<string>();
  private peer?: FairAdmission;
  private running = 0;
  private pending = 0;
  private rejected = 0;
  private failed = 0;
  private completed = 0;
  private maxWaitMs = 0;

  constructor(
    private readonly slots: number,
    private readonly perCompany: number,
    private readonly deadlineMs: number,
    private readonly limit = 1024,
    private readonly laneLimit = 32,
  ) {}

  // Pair two fixed quotas at startup. Their combined limit never grows.
  static share(left: FairAdmission, right: FairAdmission) {
    if (left === right || left.peer || right.peer)
      throw new Error('Admission queues must be distinct and unpaired.');
    left.peer = right;
    right.peer = left;
  }

  private capacity() {
    const peer = this.peer;
    if (!peer) return this.slots;
    // Always leave one permit for the other queue. As soon as it has
    // runnable work it can reclaim its quota at the next completions.
    // Never preempt a transaction or count a loan twice.
    const reserved = Math.max(peer.running, peer.ready.size ? peer.slots : 1);
    return this.slots + peer.slots - reserved;
  }

  tenantLoad(tenantId: string) {
    let queued = 0,
      posting = 0;
    for (const [key, lane] of this.lanes)
      if (key.startsWith(tenantId + '/')) {
        queued += lane.waiting.size;
        posting += lane.busy;
      }
    return { queued, posting };
  }

  snapshot() {
    return {
      running: this.running,
      pending: this.pending,
      rejected: this.rejected,
      failed: this.failed,
      completed: this.completed,
      maxWaitMs: this.maxWaitMs,
      slots: this.slots,
      capacity: this.capacity(),
    };
  }

  private declined() {
    ++this.rejected;
    return new DomainRuleViolationError({
      statusCode: 429,
      slug: 'capacity-busy',
      code: 'CAPACITY_BUSY',
      message:
        'The service is busy. This request did not start. Check the current status before resubmitting.',
    });
  }

  private offer(key: string, lane: Lane) {
    if (lane.waiting.size && lane.busy < this.perCompany) this.ready.add(key);
    else this.ready.delete(key);
    if (!lane.busy && !lane.waiting.size) this.lanes.delete(key);
  }

  private pump() {
    while (this.ready.size && this.running < this.capacity()) {
      const key = this.ready.values().next().value;
      if (key === undefined) break;
      this.ready.delete(key);
      const lane = this.lanes.get(key);
      const first = lane?.waiting.values().next().value;
      if (!lane || !first) continue;
      lane.waiting.delete(first);
      --this.pending;
      if (performance.now() >= first.expires) first.reject();
      else {
        ++lane.busy;
        ++this.running;
        first.enter();
      }
      this.offer(key, lane);
    }
  }

  async run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const lane = this.lanes.get(key) ?? { busy: 0, waiting: new Set<Ticket>() };
    if (this.pending >= this.limit || lane.waiting.size >= this.laneLimit) throw this.declined();
    this.lanes.set(key, lane);
    const start = performance.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!lane.waiting.delete(ticket)) return;
        --this.pending;
        this.offer(key, lane);
        ticket.reject();
        this.peer?.pump();
      }, this.deadlineMs);
      const ticket: Ticket = {
        expires: start + this.deadlineMs,
        enter() {
          clearTimeout(timer);
          resolve();
        },
        reject: () => {
          clearTimeout(timer);
          reject(this.declined());
        },
      };
      lane.waiting.add(ticket);
      ++this.pending;
      this.offer(key, lane);
      this.pump();
    });
    try {
      const waited = performance.now() - start;
      this.maxWaitMs = Math.max(this.maxWaitMs, Math.ceil(waited));
      if (waited >= this.deadlineMs) throw this.declined();
      try {
        const result = await job();
        ++this.completed;
        return result;
      } catch (error) {
        ++this.failed;
        throw error;
      }
    } finally {
      --lane.busy;
      --this.running;
      this.offer(key, lane);
      this.pump();
      this.peer?.pump();
    }
  }
}
