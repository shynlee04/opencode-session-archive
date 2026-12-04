/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import {
  COCKPIT_RPC,
  COCKPIT_UPDATED_EVENT,
  SUBSTRATE_RPC_ID,
  SUBSTRATE_UPDATED_EVENT,
  cockpitRpcContract,
  substrateRpcContract,
  type CockpitSnapshot,
  type SubstrateSnapshotOutput,
} from "../rpc.ts"

export const SUBSTRATE_ROUTE_NAME = "substrate"
export const SUBSTRATE_PANEL_SLOT_ID = "hivemind-substrate.panel"
export const SUBSTRATE_INSPECTOR_PANEL_ID = "substrate.inspector"
export const SUBSTRATE_SIDEBAR_SLOT_ID = "hivemind-substrate.sidebar"
export const SUBSTRATE_STATUS_SLOT_ID = "hivemind-substrate.status"

export interface CockpitRpcHandle {
  snapshot(sessionID?: string): Promise<CockpitSnapshot | SubstrateSnapshotOutput>
  onUpdated(handler: () => void): () => void
}

interface RpcCallOptionsLike {
  readonly location: { readonly directory: string }
}

interface RpcEventSubscribable {
  readonly events?: { readonly on?: (eventName: string, handler: () => void) => () => void }
  readonly on?: (eventName: string, handler: () => void) => () => void
}

type RpcSnapshotFn = (
  input: { readonly sessionID?: string },
  opts?: RpcCallOptionsLike,
) => Promise<CockpitSnapshot | SubstrateSnapshotOutput>

interface DynamicRpcClient extends RpcEventSubscribable {
  readonly snapshot?: RpcSnapshotFn
  readonly [method: string]: unknown
}

interface ClientWithRpc {
  readonly rpc?: (contract: unknown) => DynamicRpcClient
}

export interface PanelStateRef {
  readonly name?: string
  readonly sessionID?: string
}

interface PanelControllerLike {
  readonly current?: (() => PanelStateRef | undefined) | PanelStateRef
  readonly close?: () => void
}

export interface PermissionDataControl {
  readonly invalidate?: (id: string) => void
  readonly sync?: (id: string) => Promise<void>
}

export function readLocationDirectory(context: Plugin.Context): string | undefined {
  const loc = (context as unknown as { readonly location?: Record<string, unknown> }).location
  if (!loc) return undefined
  const rawDir = typeof loc.directory === "function" ? (loc.directory as () => unknown)() : loc.directory
  if (typeof rawDir === "string" && rawDir.trim().length > 0) return rawDir.trim()
  const rawWorktree = typeof loc.worktree === "function" ? (loc.worktree as () => unknown)() : loc.worktree
  if (typeof rawWorktree === "string" && rawWorktree.trim().length > 0) return rawWorktree.trim()
  return undefined
}

export function isCockpitSnapshot(value: unknown): value is CockpitSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as CockpitSnapshot).agents) &&
    Array.isArray((value as CockpitSnapshot).timeline) &&
    Array.isArray((value as CockpitSnapshot).actions) &&
    Array.isArray((value as CockpitSnapshot).harnesses)
  )
}

export function isSubstratePanelName(name: string | undefined): boolean {
  return (
    name === SUBSTRATE_INSPECTOR_PANEL_ID ||
    name === SUBSTRATE_RPC_ID ||
    name === SUBSTRATE_PANEL_SLOT_ID ||
    name === SUBSTRATE_ROUTE_NAME
  )
}

export function readActivePanelState(context: Plugin.Context): PanelStateRef | undefined {
  const panel = (context.ui as unknown as { readonly panel?: PanelControllerLike } | undefined)?.panel
  if (!panel) return undefined
  return typeof panel.current === "function" ? panel.current() : panel.current
}

export function readPermissionDataControl(context: Plugin.Context): PermissionDataControl | undefined {
  return (
    context as unknown as {
      readonly data?: { readonly session?: { readonly permission?: PermissionDataControl } }
    }
  ).data?.session?.permission
}

function subscribeRpcEvent(
  rpcClient: RpcEventSubscribable | null | undefined,
  eventName: string,
  handler: () => void,
): () => void {
  if (typeof rpcClient?.events?.on === "function") return rpcClient.events.on(eventName, () => handler())
  if (typeof rpcClient?.on === "function") return rpcClient.on(eventName, () => handler())
  return () => {}
}

export function connectCockpitRpc(context: Plugin.Context): CockpitRpcHandle | null {
  const callOptions = (): RpcCallOptionsLike | undefined => {
    const dir = readLocationDirectory(context)
    return dir ? { location: { directory: dir } } : undefined
  }
  const clientWithRpc = (context as unknown as { readonly client?: ClientWithRpc }).client
  if (typeof clientWithRpc?.rpc !== "function") return null

  let cockpitClient: DynamicRpcClient | null = null
  try {
    const candidate = clientWithRpc.rpc(cockpitRpcContract)
    if (typeof candidate?.[COCKPIT_RPC.snapshot] === "function") cockpitClient = candidate
  } catch {
    cockpitClient = null
  }
  const substrateClient = clientWithRpc.rpc(substrateRpcContract)
  return {
    snapshot: async (sessionID) => {
      const input = sessionID ? { sessionID } : {}
      const opts = callOptions()
      const cockpitSnapshotFn = cockpitClient?.[COCKPIT_RPC.snapshot]
      if (typeof cockpitSnapshotFn === "function") {
        try {
          const fn = cockpitSnapshotFn as RpcSnapshotFn
          const snap = opts ? await fn(input, opts) : await fn(input)
          if (isCockpitSnapshot(snap)) return snap
        } catch {
          // Fall back to legacy substrate RPC projection when server exposes only substrateRpcContract.
        }
      }
      const legacySnapshotFn = substrateClient.snapshot
      if (typeof legacySnapshotFn !== "function") {
        throw new Error("Substrate RPC snapshot method is unavailable")
      }
      return opts ? legacySnapshotFn(input, opts) : legacySnapshotFn(input)
    },
    onUpdated: (handler) => {
      const stops = [
        subscribeRpcEvent(substrateClient, SUBSTRATE_UPDATED_EVENT, handler),
        ...(cockpitClient ? [subscribeRpcEvent(cockpitClient, COCKPIT_UPDATED_EVENT, handler)] : []),
      ]
      return () => {
        for (const stop of stops) stop()
      }
    },
  }
}
