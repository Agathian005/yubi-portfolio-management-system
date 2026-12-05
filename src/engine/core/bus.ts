import type { Approval, ComplianceDecision, Fill, OrderBatch } from "../domain/types";

/**
 * Typed, synchronous, in-process message bus.
 *
 * Dispatch is depth-first and in subscription order, so a publish() returns only
 * after every downstream reaction (compliance → execution → custody → audit) has
 * completed. That makes each simulated day a hard barrier and every run
 * bit-for-bit reproducible.
 */
export interface Topics {
  "batch.proposed": OrderBatch;
  "order.decision": ComplianceDecision;
  "order.approved": Approval;
  fill: Fill;
  "client.event": { clientId: string; day: number; kind: string; detail: string };
}

/** The name of a bus topic. */
export type TopicName = keyof Topics;
type Handler<K extends TopicName> = (msg: Topics[K]) => void;

/**
 * The message bus agents talk through. Handlers run synchronously in subscription order; a publish loop deeper
 * than MAX_DEPTH throws instead of hanging.
 */
export class Bus {
  private handlers: { [K in TopicName]?: Array<Handler<K>> } = {};
  private depth = 0;
  static readonly MAX_DEPTH = 32;

  subscribe<K extends TopicName>(topic: K, fn: Handler<K>): void {
    ((this.handlers[topic] ??= []) as Array<Handler<K>>).push(fn);
  }

  publish<K extends TopicName>(topic: K, msg: Topics[K]): void {
    if (++this.depth > Bus.MAX_DEPTH) {
      this.depth = 0;
      throw new Error(`bus: re-entrancy depth exceeded on ${topic} (message loop?)`);
    }
    try {
      for (const handler of (this.handlers[topic] ?? []) as Array<Handler<K>>) handler(msg);
    } finally {
      this.depth--;
    }
  }
}
