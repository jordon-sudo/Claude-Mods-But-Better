/**
 * Finding OmniRoute and reading it. savvy-progress carries an identical copy
 * of this file, so both mods find the same gateway the same way.
 */

import type { EngineInterface } from 'claude-code'

import { DEFAULT_BASE_URL, callLogsUrl, originOf, readCallLogs } from './omniroute'
import type { CallLogReading } from './omniroute'
import type { Reach } from '../types'

/** Where to read and with what key. */
export type Gateway = {
  base: string
  token: string | undefined
  /** An OmniRoute API key name to filter the call log by, or ''. */
  apiKey: string
  /** Whether a person named the URL (option or ANTHROPIC_BASE_URL). */
  isConfigured: boolean
}

/** Localhost answers fast; a dead gateway must not hold anything up. */
const TIMEOUT_MS = 3000

/** Works out the URL and key from the mod's options and Claude Code's own environment. */
export async function resolveGateway(
  $: EngineInterface,
  options: Readonly<Record<string, unknown>>,
): Promise<Gateway> {
  const optBase = typeof options.baseUrl === 'string' ? originOf(options.baseUrl) : undefined
  const envBase = originOf(await $.env.get('ANTHROPIC_BASE_URL').catch(() => undefined))
  const base = optBase ?? envBase ?? DEFAULT_BASE_URL

  let token = typeof options.token === 'string' && options.token ? options.token : undefined
  // The key Claude Code already sends to OmniRoute goes back to that same
  // gateway only, never to another URL.
  if (token === undefined && envBase !== undefined && envBase === base) {
    token =
      (await $.env.get('ANTHROPIC_AUTH_TOKEN').catch(() => undefined)) ||
      (await $.env.get('ANTHROPIC_API_KEY').catch(() => undefined)) ||
      undefined
  }

  return {
    base,
    token,
    apiKey: typeof options.apiKeyFilter === 'string' ? options.apiKeyFilter.trim() : '',
    isConfigured: optBase !== undefined || envBase !== undefined,
  }
}

export type Got = { reach: Reach; body?: unknown }

/** GETs one JSON endpoint of the gateway. Never rejects. */
export async function getJson($: EngineInterface, gw: Gateway, url: string): Promise<Got> {
  try {
    const res = await $.http.fetch(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...(gw.token ? { authorization: `Bearer ${gw.token}` } : {}),
      },
      timeoutMs: TIMEOUT_MS,
    })
    if (res.status === 401 || res.status === 403) return { reach: 'auth' }
    if (!res.ok) return { reach: 'down' }
    return { reach: 'up', body: JSON.parse(res.text) as unknown }
  } catch {
    return { reach: 'down' }
  }
}

/** Reads the call log: what is in flight, the newest finished request, the totals. */
export async function readCalls(
  $: EngineInterface,
  gw: Gateway,
  sinceMs: number,
  now = 0,
): Promise<{ reach: Reach; reading?: CallLogReading }> {
  const got = await getJson($, gw, callLogsUrl(gw.base, gw.apiKey))
  return got.reach === 'up'
    ? { reach: 'up', reading: readCallLogs(got.body, sinceMs, now) }
    : { reach: got.reach }
}
