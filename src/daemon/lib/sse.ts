export interface SseBrokerOptions {
  readonly heartbeatMs?: number
  readonly maxQueueSize?: number
  readonly highWaterMark?: number
}

interface SubscriberState {
  readonly id: number
  readonly queue: string[]
  droppedCount: number
  needsResync: boolean
  closed: boolean
  controller: ReadableStreamDefaultController<Uint8Array> | null
  heartbeatTimer: ReturnType<typeof setInterval> | null
  cleanup(): void
}

const DEFAULT_HEARTBEAT_MS = 20_000
const DEFAULT_MAX_QUEUE = 64
const DEFAULT_HIGH_WATER_MARK = 4

export class SseBroker {
  private readonly encoder = new TextEncoder()
  private readonly subscribers = new Set<SubscriberState>()
  private readonly heartbeatMs: number
  private readonly maxQueueSize: number
  private readonly highWaterMark: number
  private nextSubscriberId = 1
  private nextEventId = 1

  constructor(options: SseBrokerOptions = {}) {
    this.heartbeatMs = Math.max(20, Math.trunc(options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS))
    this.maxQueueSize = Math.max(2, Math.trunc(options.maxQueueSize ?? DEFAULT_MAX_QUEUE))
    this.highWaterMark = Math.max(1, Math.trunc(options.highWaterMark ?? DEFAULT_HIGH_WATER_MARK))
  }

  subscriberCount(): number {
    return this.subscribers.size
  }

  subscribe(signal?: AbortSignal): Response {
    const subId = this.nextSubscriberId++
    const onAbort = () => sub.cleanup()
    const sub: SubscriberState = {
      id: subId,
      queue: [],
      droppedCount: 0,
      needsResync: false,
      closed: false,
      controller: null,
      heartbeatTimer: null,
      cleanup: () => {
        if (sub.closed) return
        sub.closed = true
        signal?.removeEventListener("abort", onAbort)
        if (sub.heartbeatTimer) {
          clearInterval(sub.heartbeatTimer)
          sub.heartbeatTimer = null
        }
        this.subscribers.delete(sub)
        if (sub.controller) {
          try {
            sub.controller.close()
          } catch {
            // intentional: stream controller may already be closed by client disconnect
          }
          sub.controller = null
        }
      },
    }

    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          sub.controller = controller
          this.subscribers.add(sub)
          try {
            controller.enqueue(this.encoder.encode(": connected\n\n"))
          } catch {
            // intentional: subscriber disconnected during initial handshake
            sub.cleanup()
            return
          }
          sub.heartbeatTimer = setInterval(() => {
            if (sub.closed || !sub.controller) return
            if ((sub.controller.desiredSize ?? 0) <= 0 || sub.queue.length > 0) return
            try {
              sub.controller.enqueue(this.encoder.encode(": ping\n\n"))
            } catch {
              // intentional: stream write failure indicates client closed connection
              sub.cleanup()
            }
          }, this.heartbeatMs)
          sub.heartbeatTimer.unref?.()

          if (signal) {
            if (signal.aborted) {
              sub.cleanup()
            } else {
              signal.addEventListener("abort", onAbort, { once: true })
            }
          }
        },
        pull: () => {
          this.drainSubscriber(sub)
        },
        cancel: () => {
          sub.cleanup()
        },
      },
      new CountQueuingStrategy({ highWaterMark: this.highWaterMark }),
    )

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
      },
    })
  }

  publish(eventName: string, payload: unknown): boolean {
    const eventId = this.nextEventId++
    let serialized: string
    try {
      serialized = JSON.stringify(payload ?? {})
    } catch (err) {
      // Per-event encode isolation: log warning without crashing daemon or killing subscriber streams
      console.warn(
        `[hivemind-daemon] SSE encode warning for "${eventName}": ${err instanceof Error ? err.message : String(err)}`,
      )
      return false
    }

    const frame = `id: ${eventId}\nevent: ${eventName}\ndata: ${serialized}\n\n`
    for (const sub of [...this.subscribers]) {
      if (sub.closed) continue
      if (sub.queue.length >= this.maxQueueSize) {
        sub.queue.shift()
        sub.droppedCount += 1
        sub.needsResync = true
      }
      sub.queue.push(frame)
      this.drainSubscriber(sub)
    }
    return true
  }

  private drainSubscriber(sub: SubscriberState): void {
    if (sub.closed || !sub.controller) return
    try {
      if (sub.needsResync) {
        if ((sub.controller.desiredSize ?? 0) <= 0) return
        const resyncFrame = `event: resync\ndata: ${JSON.stringify({ reason: "queue_overflow", dropped: sub.droppedCount })}\n\n`
        sub.controller.enqueue(this.encoder.encode(resyncFrame))
        sub.needsResync = false
        sub.droppedCount = 0
      }
      while (sub.queue.length > 0 && !sub.closed && (sub.controller.desiredSize ?? 0) > 0) {
        const nextFrame = sub.queue.shift()!
        sub.controller.enqueue(this.encoder.encode(nextFrame))
      }
    } catch {
      // intentional: subscriber stream closed concurrently during flush
      sub.cleanup()
    }
  }

  closeAll(): void {
    for (const sub of [...this.subscribers]) {
      sub.cleanup()
    }
  }
}
